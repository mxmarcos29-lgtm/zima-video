"""Execute com PYTHONPATH=worker python -m unittest discover -s test."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

import numpy as np

from compressor import Compressor
from zima_worker import cluster_tracks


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

    def test_missing_sample_stops_measurement(self):
        c = Compressor({})
        c._input_args = Mock(return_value=[])
        c._run_ff = Mock(return_value=(1, ''))
        with tempfile.TemporaryDirectory() as tmp, self.assertRaisesRegex(RuntimeError, 'amostra 1 de 3'):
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
