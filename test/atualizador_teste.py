"""Testa worker/atualizador.py contra um servidor de verdade (chamado por server.test.js: endereço e código)."""
import json
import os
import sys
import tempfile
import urllib.request

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'worker'))
import atualizador as up  # noqa: E402

server, token = sys.argv[1:3]


def get(path):
    return urllib.request.urlopen(urllib.request.Request(server + path, headers={'Authorization': 'Bearer ' + token}), timeout=20).read()


def put(base, name, text):
    with open(os.path.join(base, name), 'w', encoding='utf-8') as f:
        f.write(text)


def fails(fn):
    try:
        fn()
    except Exception:
        return True
    return False


man = json.loads(get('/api/worker/version'))
data = get('/api/worker/update.zip')

with tempfile.TemporaryDirectory() as base:
    put(base, 'ajudante.pyw', 'versao = 1\n'); put(base, 'config.json', '{"token": "x"}')
    old = {'ajudante.pyw', 'config.json'}
    assert set(up.changed(man, base)) == set(man['files'])

    # pacote adulterado, incompleto ou com nome estranho: recusado, e nada muda
    bad = dict(man, files=dict(man['files'], **{'faces.py': '0' * 64}))
    assert fails(lambda: up.stage(bad, data, base))
    assert fails(lambda: up.changed({'files': dict(man['files'], **{'../fora.py': '0'})}, base))
    assert fails(lambda: up.changed({'files': dict(man['files'], **{'config.json': '0'})}, base))
    assert {n for n in os.listdir(base) if n != '.atualizacao'} == old

    # troca certa
    assert set(up.stage(man, data, base)) == set(man['files'])
    up.apply(man, base)
    assert up.changed(man, base) == [] and up.read_state(base)['phase'] == 'testando'
    assert open(os.path.join(base, 'config.json')).read() == '{"token": "x"}'

    # volta atrás: os arquivos antigos voltam e os que não existiam somem
    up.restore(base)
    assert open(os.path.join(base, 'ajudante.pyw')).read() == 'versao = 1\n'
    assert {n for n in os.listdir(base) if n != '.atualizacao'} == old

    # PC desligado no meio da troca
    up.stage(man, data, base); up.apply(man, base); up.write_state(base, phase='trocando')
    assert up.recover(base) and not up.recover(base)
    assert open(os.path.join(base, 'ajudante.pyw')).read() == 'versao = 1\n'

    # versão nova que não abre: volta sozinha, reabre a antiga e marca a versão como ruim
    put(base, 'ajudante.pyw', 'import os\nopen(os.path.join(os.path.dirname(os.path.abspath(__file__)), "reabriu"), "w").close()\n')
    os.makedirs(os.path.join(base, '.atualizacao', 'novo'), exist_ok=True)
    put(os.path.join(base, '.atualizacao', 'novo'), 'ajudante.pyw', 'raise SystemExit(1)\n')
    up.apply({'version': 'quebrada'}, base)
    assert up.launch_and_watch([], base, timeout=20) is False
    assert up.read_state(base)['bad'] == 'quebrada' and 'reabriu' in open(os.path.join(base, 'ajudante.pyw')).read()
    for _ in range(50):
        if os.path.exists(os.path.join(base, 'reabriu')):
            break
        up.time.sleep(0.1)
    assert os.path.exists(os.path.join(base, 'reabriu'))

    # versão nova que abre e confirma
    put(os.path.join(base, '.atualizacao', 'novo'), 'ajudante.pyw',
        f'import sys\nsys.path.insert(0, {os.path.dirname(up.__file__)!r})\nimport atualizador as u\nu.confirm({base!r})\n')
    up.apply({'version': 'boa'}, base)
    assert up.launch_and_watch([], base, timeout=20) is True and up.read_state(base)['bad'] == ''
print('ok')
