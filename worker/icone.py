"""Zima Video — Ajudante: ícone do programa e pequenos ícones da janela (desenhados aqui, sem arquivos de imagem).

    python icone.py            grava zima.ico (usado nos atalhos, na janela e na barra de tarefas)
"""
import math
import os

from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
ICO_PATH = os.path.join(HERE, 'zima.ico')

# estilo vidro (igual ao app): forma sólida atrás, vidro fosco na frente com a forma desfocada por dentro
PURPLE = (139, 92, 246)
ICON_VERSION = '2-vidro'  # muda quando o desenho do ícone muda (regrava o zima.ico)
STATE_COLORS = {'working': (34, 197, 94), 'paused': (148, 156, 175), 'offline': (239, 68, 68), 'idle': (59, 130, 246)}


def _rgb(c):
    return tuple(int(c[i:i + 2], 16) for i in (1, 3, 5)) if isinstance(c, str) else tuple(c[:3])


def _mix(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def _glass(S, front_box, radius, accent, under, blob, line_a=90, front_a=40):
    """Composição de vidro num quadro S×S transparente.
    blob = (cx, cy, r) do círculo de trás; under = cor do fundo onde o ícone fica (vista através do vidro)."""
    accent = _rgb(accent); under = _rgb(under)
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    cx, cy, r = blob
    back = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(back).ellipse([cx - r, cy - r, cx + r, cy + r], fill=accent + (255,))
    img.alpha_composite(back)
    # dentro do vidro: fundo + forma desfocada + véu claro
    inner = Image.new('RGBA', (S, S), under + (255,))
    inner.alpha_composite(back.filter(ImageFilter.GaussianBlur(S * 0.045)))
    inner.alpha_composite(Image.new('RGBA', (S, S), (255, 255, 255, front_a)))
    mask = Image.new('L', (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle(front_box, radius=radius, fill=255)
    img.paste(inner, (0, 0), mask)
    ImageDraw.Draw(img).rounded_rectangle(front_box, radius=radius, outline=(255, 255, 255, line_a), width=max(1, int(S * 0.008)))
    return img


def make_icon(size=256, state=None, accent=PURPLE):
    """Ícone principal: play de vidro sobre preto (mesmo desenho do app).
    state (bandeja): bolinha no canto — verde trabalhando, cinza pausado, vermelho sem conexão."""
    S = max(size, 16) * 4  # desenha grande e reduz (bordas lisas)
    k = S / 512
    tile = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(tile).rounded_rectangle([0, 0, S - 1, S - 1], radius=int(114 * k), fill=(0, 0, 0, 255))
    small = size < 32  # nos tamanhos pequenos, tudo um pouco maior para não sumir
    fb = [84 * k, 140 * k, 374 * k, 430 * k] if not small else [56 * k, 132 * k, 396 * k, 472 * k]
    tile.alpha_composite(_glass(S, fb, int(80 * k), accent, (0, 0, 0), (340 * k, 170 * k, 110 * k),
                                line_a=int(255 * .35), front_a=int(255 * .16)))
    d = ImageDraw.Draw(tile)
    z = 1.0 if not small else 1.3
    cx, cy = (fb[0] + fb[2]) / 2 - 3 * k * z, (fb[1] + fb[3]) / 2
    pts = [(cx + (x - 226) * k * z, cy + (y - 285) * k * z) for (x, y) in ((184, 235), (184, 335), (269, 285))]
    d.polygon(pts, fill=(255, 255, 255, 255))
    d.line(pts + [pts[0]], fill=(255, 255, 255, 255), width=int(14 * k * z), joint='curve')
    for (px, py) in pts:
        rr = 7 * k * z; d.ellipse([px - rr, py - rr, px + rr, py + rr], fill=(255, 255, 255, 255))
    if state in STATE_COLORS:
        r = S * 0.2; x, y = S - r - S * 0.02, S - r - S * 0.02
        d.ellipse([x - r - S * 0.035, y - r - S * 0.035, x + r + S * 0.035, y + r + S * 0.035], fill=(0, 0, 0, 255))
        d.ellipse([x - r, y - r, x + r, y + r], fill=STATE_COLORS[state] + (255,))
    return tile.resize((size, size), Image.LANCZOS)


def ensure_ico(path=ICO_PATH, force=False):
    """Grava o .ico com vários tamanhos (o Windows escolhe o melhor para cada lugar)."""
    stamp = path + '.versao'
    try:
        with open(stamp, encoding='utf-8') as f:
            same = f.read().strip() == ICON_VERSION
    except OSError:
        same = False
    if os.path.exists(path) and same and not force:
        return path
    sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
    imgs = [make_icon(s) for s in sizes]
    try:
        imgs[-1].save(path, format='ICO', sizes=[(s, s) for s in sizes], append_images=imgs[:-1])
    except TypeError:  # Pillow antigo
        imgs[-1].save(path, format='ICO', sizes=[(s, s) for s in sizes])
    try:
        with open(stamp, 'w', encoding='utf-8') as f:
            f.write(ICON_VERSION)
    except OSError:
        pass
    return path


# ---------------------------------------------------------------- pequenos ícones da janela
def glyph(name, color=(255, 255, 255), size=48):
    """Ícones simples de traço (casa, rosto, engrenagem…), na cor pedida, fundo transparente."""
    S = 128
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    c = tuple(color) + (255,)
    w = 10

    def circ(x, y, r, fill=None, outline=c, width=w):
        d.ellipse([x - r, y - r, x + r, y + r], fill=fill, outline=outline, width=width)

    def dot(x, y, r):
        d.ellipse([x - r, y - r, x + r, y + r], fill=c)

    def line(pts, width=w):
        d.line(pts, fill=c, width=width, joint='curve')
        for (x, y) in (pts[0], pts[-1]):
            dot(x, y, width / 2)

    if name == 'home':
        line([(20, 62), (64, 22), (108, 62)])
        d.rounded_rectangle([32, 56, 96, 106], radius=10, outline=c, width=w)
        d.rounded_rectangle([56, 78, 72, 106], radius=4, fill=c)
    elif name == 'face':
        circ(64, 64, 44)
        dot(48, 54, 7); dot(80, 54, 7)
        d.arc([42, 52, 86, 90], 20, 160, fill=c, width=w)
    elif name == 'compress':
        line([(64, 14), (64, 50)]); line([(46, 34), (64, 52), (82, 34)])
        line([(64, 114), (64, 78)]); line([(46, 94), (64, 76), (82, 94)])
        line([(22, 64), (106, 64)])
    elif name == 'history':
        circ(64, 64, 44)
        line([(64, 38), (64, 64), (84, 76)])
    elif name == 'log':
        for y in (36, 64, 92):
            dot(26, y, 7); line([(44, y), (106, y)])
    elif name == 'settings':
        for k in range(8):
            a = math.radians(k * 45)
            x, y = 64 + 40 * math.cos(a), 64 + 40 * math.sin(a)
            d.line([(64 + 26 * math.cos(a), 64 + 26 * math.sin(a)), (x, y)], fill=c, width=20)
        circ(64, 64, 32, fill=c)
        d.ellipse([50, 50, 78, 78], fill=(0, 0, 0, 0))
    elif name == 'palette':
        circ(64, 64, 46)
        for (x, y) in ((46, 44), (74, 40), (90, 62), (44, 76)):
            dot(x, y, 9)
    elif name == 'film':
        d.rounded_rectangle([18, 26, 110, 102], radius=12, outline=c, width=w)
        for x in (32, 52, 72, 92):
            d.rectangle([x - 4, 34, x + 4, 42], fill=c); d.rectangle([x - 4, 86, x + 4, 94], fill=c)
        d.polygon([(54, 52), (54, 76), (76, 64)], fill=c)
    elif name == 'people':
        circ(48, 46, 18); d.arc([16, 70, 80, 130], 200, 340, fill=c, width=w)
        circ(86, 50, 14, width=8); d.arc([66, 76, 116, 126], 210, 330, fill=c, width=8)
    elif name == 'disk':
        d.ellipse([22, 18, 106, 46], outline=c, width=w)
        d.line([(22, 32), (22, 96)], fill=c, width=w); d.line([(106, 32), (106, 96)], fill=c, width=w)
        d.arc([22, 82, 106, 110], 0, 180, fill=c, width=w)
        d.arc([22, 50, 106, 78], 0, 180, fill=c, width=w)
    elif name == 'cpu':
        d.rounded_rectangle([32, 32, 96, 96], radius=10, outline=c, width=w)
        d.rounded_rectangle([50, 50, 78, 78], radius=4, fill=c)
        for k in (48, 64, 80):
            for (a, b) in (((k, 14), (k, 30)), ((k, 98), (k, 114)), ((14, k), (30, k)), ((98, k), (114, k))):
                d.line([a, b], fill=c, width=8)
    elif name == 'gpu':
        d.rounded_rectangle([12, 34, 116, 94], radius=10, outline=c, width=w)
        circ(50, 64, 18, width=8); circ(88, 64, 12, width=8)
        d.line([(22, 94), (22, 110)], fill=c, width=8)
    elif name == 'clock':
        circ(64, 64, 44); line([(64, 38), (64, 64), (84, 76)])
    elif name == 'play':
        d.polygon([(42, 26), (42, 102), (104, 64)], fill=c)
    elif name == 'pause':
        d.rounded_rectangle([34, 26, 56, 102], radius=6, fill=c); d.rounded_rectangle([72, 26, 94, 102], radius=6, fill=c)
    elif name == 'server':
        for y in (20, 54, 88):
            d.rounded_rectangle([20, y, 108, y + 26], radius=7, outline=c, width=8)
            dot(36, y + 13, 5)
    elif name == 'open':
        d.rounded_rectangle([18, 30, 98, 110], radius=12, outline=c, width=w)
        line([(60, 68), (108, 20)]); line([(78, 20), (108, 20), (108, 50)])
    elif name == 'bolt':
        d.polygon([(72, 10), (28, 72), (60, 72), (52, 118), (100, 52), (66, 52)], fill=c)
    elif name == 'check':
        line([(26, 66), (52, 92), (102, 36)], width=14)
    elif name == 'warn':
        d.polygon([(64, 14), (118, 108), (10, 108)], outline=c, width=w)
        line([(64, 48), (64, 76)]); dot(64, 92, 7)
    return img.resize((size, size), Image.LANCZOS)


def badge(name, color, size=80, under=(17, 17, 22), dark=True):
    """Ícone de vidro: círculo na cor de destaque atrás, quadrado de vidro fosco na frente e o desenho por cima.
    under = cor do cartão onde ele fica (aparece através do vidro)."""
    S = size * 4
    fb = [S * 0.06, S * 0.2, S * 0.8, S * 0.94]
    acc = _rgb(color)
    tint = _mix(_rgb(under), acc, .32 if dark else .3)  # o vidro puxa um pouco para a cor de destaque, como no app
    img = _glass(S, fb, int(S * 0.22), acc, tint, (S * 0.68, S * 0.31, S * 0.25),
                 line_a=64 if dark else 235, front_a=22 if dark else 120)
    gs = 0.5 if size <= 24 else 0.42  # nos tamanhos pequenos o desenho ocupa mais do vidro
    g = glyph(name, (255, 255, 255) if dark else _mix(acc, (30, 20, 70), .45), int(S * gs))
    img.alpha_composite(g, (int((fb[0] + fb[2]) / 2 - S * gs / 2), int((fb[1] + fb[3]) / 2 - S * gs / 2)))
    return img.resize((size, size), Image.LANCZOS)


def dot(color, size=24):
    S = size * 4
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(img).ellipse([0, 0, S - 1, S - 1], fill=tuple(color) + (255,))
    return img.resize((size, size), Image.LANCZOS)


if __name__ == '__main__':
    p = ensure_ico(force=True)
    print('ícone gravado em', p)
