"""Zima Video — Ajudante: ícone do programa e pequenos ícones da janela (desenhados aqui, sem arquivos de imagem).

    python icone.py            grava zima.ico (usado nos atalhos, na janela e na barra de tarefas)
"""
import math
import os

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
ICO_PATH = os.path.join(HERE, 'zima.ico')

# degradê do ícone: anil → roxo → rosa
GRAD = [(0.0, (79, 107, 255)), (0.5, (146, 84, 255)), (1.0, (255, 92, 150))]
STATE_COLORS = {'working': (34, 197, 94), 'paused': (148, 156, 175), 'offline': (239, 68, 68), 'idle': (59, 130, 246)}


def _lerp(stops, t):
    for (t0, c0), (t1, c1) in zip(stops, stops[1:]):
        if t <= t1:
            k = (t - t0) / max(1e-6, t1 - t0)
            return tuple(int(c0[i] + (c1[i] - c0[i]) * k) for i in range(3))
    return stops[-1][1]


def _gradient(s):
    """Degradê na diagonal (canto de cima à esquerda → canto de baixo à direita)."""
    small = 64
    g = Image.new('RGB', (small, small))
    px = g.load()
    for y in range(small):
        for x in range(small):
            px[x, y] = _lerp(GRAD, (x + y) / (2 * (small - 1)))
    return g.resize((s, s), Image.BILINEAR)


def make_icon(size=256, state=None):
    """Ícone principal: quadrado arredondado colorido, botão de play e cantos de 'leitura de rosto'.
    state (bandeja): bolinha no canto — verde trabalhando, cinza pausado, vermelho sem conexão."""
    S = max(size, 16) * 4  # desenha grande e reduz (bordas lisas)
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    mask = Image.new('L', (S, S), 0)
    m = int(S * 0.04)
    ImageDraw.Draw(mask).rounded_rectangle([m, m, S - m - 1, S - m - 1], radius=int(S * 0.24), fill=255)
    img.paste(_gradient(S), (0, 0), mask)
    d = ImageDraw.Draw(img)
    # brilho suave em cima
    hl = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(hl).ellipse([-S * 0.3, -S * 0.75, S * 1.3, S * 0.45], fill=(255, 255, 255, 34))
    img = Image.alpha_composite(img, Image.composite(hl, Image.new('RGBA', (S, S), (0, 0, 0, 0)), mask))
    d = ImageDraw.Draw(img)
    white = (255, 255, 255, 255)
    # cantos de "enquadrar o rosto" (somem nos tamanhos pequenos para não virar borrão)
    if size >= 32:
        a, b = S * 0.22, S * 0.78; L = S * 0.13; w = max(2, int(S * 0.045))
        for (x, y, dx, dy) in ((a, a, 1, 1), (b, a, -1, 1), (a, b, 1, -1), (b, b, -1, -1)):
            d.line([(x, y + dy * L), (x, y), (x + dx * L, y)], fill=(255, 255, 255, 215), width=w, joint='curve')
            r = w / 2
            for (px, py) in ((x, y + dy * L), (x + dx * L, y), (x, y)):
                d.ellipse([px - r, py - r, px + r, py + r], fill=(255, 255, 255, 215))
    # play arredondado
    cx, cy = S * 0.525, S * 0.5; R = S * (0.2 if size >= 32 else 0.27)
    pts = [(cx + R * math.cos(math.radians(a)), cy + R * math.sin(math.radians(a))) for a in (0, 120, 240)]
    d.polygon(pts, fill=white)
    rr = R * 0.18
    for (px, py) in pts:
        d.ellipse([px - rr, py - rr, px + rr, py + rr], fill=white)
    d.line(pts + [pts[0]], fill=white, width=int(rr * 2), joint='curve')
    if state in STATE_COLORS:
        r = S * 0.2; x, y = S - r - S * 0.02, S - r - S * 0.02
        d.ellipse([x - r - S * 0.035, y - r - S * 0.035, x + r + S * 0.035, y + r + S * 0.035], fill=(20, 22, 30, 255))
        d.ellipse([x - r, y - r, x + r, y + r], fill=STATE_COLORS[state] + (255,))
    return img.resize((size, size), Image.LANCZOS)


def ensure_ico(path=ICO_PATH, force=False):
    """Grava o .ico com vários tamanhos (o Windows escolhe o melhor para cada lugar)."""
    if os.path.exists(path) and not force:
        return path
    sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
    imgs = [make_icon(s) for s in sizes]
    try:
        imgs[-1].save(path, format='ICO', sizes=[(s, s) for s in sizes], append_images=imgs[:-1])
    except TypeError:  # Pillow antigo
        imgs[-1].save(path, format='ICO', sizes=[(s, s) for s in sizes])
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


def badge(name, color, size=80):
    """Círculo colorido com o ícone branco no meio."""
    S = size * 4
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(img).ellipse([0, 0, S - 1, S - 1], fill=tuple(color) + (255,))
    g = glyph(name, (255, 255, 255), int(S * 0.5))
    img.alpha_composite(g, (S // 4, S // 4))
    return img.resize((size, size), Image.LANCZOS)


def dot(color, size=24):
    S = size * 4
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(img).ellipse([0, 0, S - 1, S - 1], fill=tuple(color) + (255,))
    return img.resize((size, size), Image.LANCZOS)


if __name__ == '__main__':
    p = ensure_ico(force=True)
    print('ícone gravado em', p)
