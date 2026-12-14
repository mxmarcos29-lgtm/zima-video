"""Execute com PYTHONPATH=worker python -m unittest discover -s test."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import numpy as np

from compressor import Compressor, venc_args
from faces import SafeSession
from zima_worker import Helper, cluster_tracks


class WorkerTests(unittest.TestCase):
    def test_same_frame_constraint_survives_merges(self):
        faces = [dict(q=1, frame=f, emb=np.array([1, 0], dtype=np.float32))
                 for f in (0, 1, 2, 0)]
        groups = cluster_tracks(faces, [[0], [1], [2], [3]])
        self.assertEqual([g['faces'] for g in groups], [[0, 1, 2], [3]])
        self.assertEqual([g['co'] for g in groups], [[1], [0]])

    def test_quality_requires_worst_frames(self):
        c = Compressor({})
        c._progress = Mock(return_value=False)
        c._measure = lambda samples, enc, variant, codec, q, *args: (97, 92 if q <= 21 else 91, .5)
        result = c._search({}, [], 'libx264', 0, 'h264', dict(crf=19, vmaf=95), '.')
        self.assertEqual(result, (21, 97, .5, True))

    def test_incomplete_samples_use_default_without_vmaf(self):
        job = dict(id='test', name='teste', url='/video', duration=120,
                   spec=dict(outExt='.mp4', maps=[], post=[],
                             v=dict(codec='h264', crf=19, measure=True)))
        for rc, size in [(1, 2000), (0, None), (0, 1000)]:
            with self.subTest(rc=rc, size=size), tempfile.TemporaryDirectory() as tmp:
                c = Compressor(dict(server='local'))
                c.pick = Mock(return_value=('libx264', 0))
                c._vmaf_ok = Mock(return_value=True)
                c._input_args = Mock(return_value=[])
                c._search = Mock()
                c.say = Mock()

                def extract(cmd, timeout):
                    path = Path(cmd[-1])
                    if path.name == 'amostra0.mkv':
                        path.write_bytes(b'x' * 2000)
                        return 0, ''
                    if size is not None:
                        path.write_bytes(b'x' * size)
                    return rc, ''

                c._run_ff = Mock(side_effect=extract)
                # Intercepta o início da compressão completa e confere o comando.
                with patch('compressor.subprocess.Popen', side_effect=InterruptedError) as start:
                    with self.assertRaises(InterruptedError):
                        c._process(job, tmp)
                cmd = start.call_args.args[0]
                self.assertEqual(cmd[cmd.index('-crf') + 1], '19')
                self.assertEqual(Path(cmd[-1]).name, 'test.mp4')
                self.assertEqual(c._run_ff.call_count, 2)
                c._search.assert_not_called()
                self.assertIsNone(c.current['vmaf'])
                self.assertTrue(any('Amostra 2 de 3' in call.args[0] for call in c.say.call_args_list))

    def test_interrupted_extraction_does_not_start_compression(self):
        c = Compressor({})
        c._input_args = Mock(return_value=[])
        c._run_ff = Mock(side_effect=InterruptedError('ajudante fechado'))
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(InterruptedError):
            c._samples('local', 120, tmp)

    def test_invalid_measurement_is_rejected(self):
        c = Compressor({})
        with tempfile.TemporaryDirectory() as tmp:
            sample = Path(tmp, 'amostra.mkv')
            sample.write_bytes(b'original')
            for rc, scores in [(1, [99]), (0, []), (0, ['NaN']), (0, [float('inf')])]:
                def simulate(cmd, cwd=None, **kwargs):
                    if cwd is None:
                        Path(cmd[-1]).write_bytes(b'test')
                        return 0, ''
                    report = dict(pooled_metrics=dict(vmaf=dict(mean=99)),
                                  frames=[dict(metrics=dict(vmaf=x)) for x in scores])
                    Path(tmp, 'vmaf.json').write_text(json.dumps(report))
                    return rc, ''
                c._run_ff = simulate
                with self.subTest(rc=rc, scores=scores), self.assertRaisesRegex(RuntimeError, 'medição'):
                    c._measure([str(sample)], 'libx264', 0, 'h264', 19, dict(gop=60), tmp)

    def test_gpu_retry_reuses_samples_and_remeasures(self):
        c = Compressor(dict(server='local'))
        c.pick = Mock(side_effect=[('h264_nvenc', 0), ('libx264', 0)])
        c._gpu_failed = Mock()
        c._vmaf_ok = Mock(return_value=True)
        c._samples = Mock(return_value=['amostra.mkv'])
        c._search = Mock(side_effect=[RuntimeError('GPU'), RuntimeError('CPU')])
        job = dict(name='teste', url='/video', spec=dict(v=dict(codec='h264', crf=19, measure=True)))
        with self.assertRaisesRegex(RuntimeError, 'CPU'):
            c._process(job, '.')
        c._samples.assert_called_once()
        self.assertEqual(c._search.call_count, 2)
        self.assertEqual([call.args[2] for call in c._search.call_args_list], ['h264_nvenc', 'libx264'])

    def test_amf_av1_profile_matches_measurement(self):
        for variant in (0, 2, 1):
            args = ('av1_amf', 'av1', 27, 240, variant)
            self.assertEqual(venc_args(*args), venc_args(*args, best=True))
            self.assertEqual(venc_args(*args, fast=True), venc_args(*args, best=True))

    @patch('compressor.subprocess.run')
    def test_amf_keeps_ten_bits_when_high_quality_unavailable(self, run):
        run.side_effect = [Mock(returncode=1, stderr=b'unsupported'), Mock(returncode=0)]
        self.assertEqual(Compressor({}).pick('av1'), ('av1_amf', 2))
        first, second = [call.args[0] for call in run.call_args_list]
        self.assertIn('high_quality', first)
        self.assertIn('quality', second)
        self.assertIn('p010le', second)

    @patch('faces.make_session')
    def test_gpu_batch_limit_preserves_order_and_remainder(self, make):
        sizes = []
        def infer(names, feeds):
            batch = feeds['images']
            sizes.append(len(batch))
            if len(batch) > 4:
                raise RuntimeError('batch too large')
            return [batch * 2, batch + 1]
        make.return_value.get_providers.return_value = ['DmlExecutionProvider']
        make.return_value.run.side_effect = infer
        session = SafeSession('arcface')
        data = np.arange(17).reshape(17, 1)
        for i in range(2):
            sizes.clear()
            a, b = session.run(None, {'images': data})
            np.testing.assert_array_equal(a, data * 2)
            np.testing.assert_array_equal(b, data + 1)
            self.assertEqual(sizes, ([17, 8] if i == 0 else []) + [4, 4, 4, 4, 1])
        make.assert_called_once()

    @patch('zima_worker.sample_times', return_value=list(range(10)))
    @patch('zima_worker.mem_tight', return_value=False)
    @patch('zima_worker.ThreadPoolExecutor')
    def test_reader_limit(self, pool, tight, times):
        for level, limit in [('leve', 1), ('medio', 2), ('maximo', 3)]:
            worker = Helper(dict(server='http://localhost', parallel=3))
            worker.eng = Mock(gpu=True)
            worker.level = level
            worker._breathe = Mock()
            pending = set()
            def submit(fn, url, t):
                pending.add(t)
                self.assertLessEqual(len(pending), limit)
                return Mock(result=lambda: pending.remove(t) or [])
            pool.return_value.submit.side_effect = submit
            worker.analyze(dict(path='test', url='/test', key='k'))
            self.assertFalse(pending)
