"""Zima Video — Ajudante: atualização automática.

A versão nova vem do próprio Zima Video (o NAS), que já traz o ajudante certo para a versão do app.
  1. confere:  compara os arquivos daqui com os do NAS (SHA-256);
  2. baixa:    guarda em .atualizacao/novo, confere cada arquivo e instala componentes novos, se houver;
  3. troca:    copia os arquivos atuais para .atualizacao/anterior e põe os novos no lugar;
  4. reabre:   abre a versão nova e espera ela confirmar que funcionou; se ela não abrir, volta a anterior.
A configuração, o histórico e os modelos baixados nunca são tocados.
"""
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import time
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
IS_WIN = os.name == 'nt'
# só arquivos do programa, sem pastas no nome (nada de .json: a configuração e o histórico são seus)
SAFE = re.compile(r'^[A-Za-z0-9-][A-Za-z0-9_-]*\.(py|pyw|txt|bat|md)$')
MAX_ZIP = 20 * 1024 * 1024


def _p(base, *a):
    return os.path.join(base, '.atualizacao', *a)


def _sha(path):
    try:
        with open(path, 'rb') as f:
            return hashlib.sha256(f.read()).hexdigest()
    except OSError:
        return None


# ---------------------------------------------------------------- situação (sobrevive ao reinício)
def read_state(base=HERE):
    try:
        with open(_p(base, 'estado.json'), encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def write_state(base=HERE, **kw):
    st = dict(read_state(base), **kw)
    os.makedirs(_p(base), exist_ok=True)
    tmp = _p(base, 'estado.json.tmp')
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(st, f)
    _replace(tmp, _p(base, 'estado.json'))
    return st


def _replace(src, dst):
    """No Windows o antivírus pode segurar o arquivo por um instante: tenta algumas vezes."""
    for i in range(12):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if i == 11:
                raise
            time.sleep(0.25)


# ---------------------------------------------------------------- conferir e baixar
def changed(manifest, base=HERE):
    """Arquivos que estão diferentes (ou faltando) aqui. Lista vazia = já está atualizado."""
    files = manifest.get('files') or {}
    if 'ajudante.pyw' not in files or 'atualizador.py' not in files:
        raise RuntimeError('o NAS não mandou a lista completa de arquivos')
    bad = [n for n in files if not SAFE.match(n)]
    if bad:
        raise RuntimeError(f'nome de arquivo não aceito: {bad[0]}')
    return [n for n, h in files.items() if _sha(os.path.join(base, n)) != h]


def stage(manifest, data, base=HERE):
    """Confere o pacote baixado e deixa os arquivos prontos em .atualizacao/novo."""
    new = _p(base, 'novo')
    shutil.rmtree(new, ignore_errors=True); os.makedirs(new)
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        items = {i.filename.rsplit('/', 1)[-1]: i for i in z.infolist()}
        for name in changed(manifest, base):
            want = manifest['files'][name]
            if name not in items or items[name].file_size > MAX_ZIP:
                raise RuntimeError(f'o pacote veio incompleto ({name})')
            body = z.read(items[name])
            if hashlib.sha256(body).hexdigest() != want:
                raise RuntimeError(f'o arquivo {name} chegou diferente do esperado')
            if name.endswith(('.py', '.pyw')):
                compile(body, name, 'exec')   # um arquivo quebrado nem chega a ser instalado
            with open(os.path.join(new, name), 'wb') as f:
                f.write(body)
    return sorted(os.listdir(new))


def install_requirements(base=HERE):
    """Componentes novos do Python, só quando a lista mudou. Antes da troca: se falhar, nada muda."""
    req = _p(base, 'novo', 'requirements.txt')
    if not os.path.exists(req):
        return
    py = sys.executable
    if py.lower().endswith('pythonw.exe'):
        py = py[:-len('pythonw.exe')] + 'python.exe'
    r = subprocess.run([py, '-m', 'pip', 'install', '--disable-pip-version-check', '-r', req], capture_output=True, text=True,
                       errors='replace', timeout=1800, creationflags=0x08000000 if IS_WIN else 0)
    if r.returncode:
        last = (r.stderr or r.stdout or '').strip().splitlines()[-1:] or ['erro do pip']
        raise RuntimeError(f'não consegui instalar um componente novo: {last[0][:160]}')


# ---------------------------------------------------------------- trocar e voltar atrás
def apply(manifest, base=HERE):
    new, old = _p(base, 'novo'), _p(base, 'anterior')
    names = sorted(os.listdir(new))
    if not names:
        raise RuntimeError('nada para instalar')
    shutil.rmtree(old, ignore_errors=True); os.makedirs(old)
    added = []
    for n in names:
        src = os.path.join(base, n)
        if os.path.exists(src):
            shutil.copy2(src, os.path.join(old, n))
        else:
            added.append(n)
    write_state(base, phase='trocando', version=manifest.get('version'), added=added, error='')
    try:
        for n in names:
            _replace(os.path.join(new, n), os.path.join(base, n))
    except OSError:
        restore(base)
        raise
    write_state(base, phase='testando')
    return names


def restore(base=HERE):
    old = _p(base, 'anterior')
    for n in os.listdir(old) if os.path.isdir(old) else []:
        tmp = _p(base, n + '.tmp')
        shutil.copy2(os.path.join(old, n), tmp)
        _replace(tmp, os.path.join(base, n))
    for n in read_state(base).get('added') or []:
        if SAFE.match(n):
            try: os.remove(os.path.join(base, n))
            except OSError: pass
    write_state(base, phase='ok', added=[])


def recover(base=HERE):
    """O PC desligou no meio da troca: volta tudo para a versão anterior. True = precisa reabrir."""
    if read_state(base).get('phase') != 'trocando':
        return False
    restore(base)
    return True


def confirm(base=HERE):
    """A versão nova abriu direito. Devolve a versão quando acabou de atualizar."""
    st = read_state(base)
    if st.get('phase') != 'testando':
        return None
    write_state(base, phase='ok', bad='', error='')
    return st.get('version') or '?'


def launch(args=(), base=HERE):
    exe = sys.executable
    w = os.path.join(os.path.dirname(exe), 'pythonw.exe')
    return subprocess.Popen([w if os.path.exists(w) else exe, os.path.join(base, 'ajudante.pyw'), *args], cwd=base, close_fds=True)


def launch_and_watch(args=(), base=HERE, timeout=90):
    """Abre a versão nova e espera ela confirmar. Se ela fechar sem confirmar, volta a anterior e reabre."""
    child = launch(['--atualizado', *args], base)
    end = time.time() + timeout
    while time.time() < end:
        dead = child.poll() is not None
        if read_state(base).get('phase') == 'ok':
            return True
        if dead:
            break
        time.sleep(0.3)
    else:
        return True   # continua aberta (ex.: esperando uma resposta sua): deixa como está
    version = read_state(base).get('version')
    restore(base)
    write_state(base, bad=version, error='a versão nova não abriu')
    launch(['--atualizado', *args], base)
    return False
