"""Zima Video — Ajudante (janela).

Analisa os rostos dos vídeos e comprime os vídeos pedidos no app usando o seu PC, e deixa você decidir
quanto do PC ele pode usar:
  • Automático: pouco (ou nada) enquanto você usa o PC, e o máximo quando o PC fica parado;
    pausa sozinho em jogos/filmes em tela cheia e na bateria do notebook.
  • Fixo: um nível escolhido por você (Pausado, Leve, Médio ou Máximo).
Fica na bandeja do Windows (perto do relógio) quando a janela é fechada.

Abrir:  ajudante.pyw   (duplo clique, ou pelo atalho criado na instalação)
        ajudante.pyw --bandeja   (abre já escondido na bandeja — usado ao iniciar com o Windows)
"""
import json
import os
import queue
import socket
import subprocess
import sys
import threading
import time
import tkinter as tk
import webbrowser
from collections import deque
from tkinter import messagebox, ttk

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
os.chdir(HERE)

# sem console (pythonw): os avisos vão para um arquivo
if sys.stdout is None or sys.stderr is None:
    _logf = open(os.path.join(HERE, 'ajudante.log'), 'a', encoding='utf-8', buffering=1)
    sys.stdout = sys.stderr = _logf

IS_WIN = os.name == 'nt'
APP = 'Zima Video — Ajudante'
APP_ID = 'ZimaVideo.Ajudante'   # o Windows usa para agrupar na barra de tarefas com o ícone certo (e não o do Python)
SINGLE_PORT = 47913             # só uma cópia aberta por vez (a segunda só traz a primeira para frente)
CTK_VERSION = '5.2.2'


def _ensure_ctk():
    """A aparência nova usa o CustomTkinter. Quem atualizou só copiando os arquivos ainda não tem: instala sozinho."""
    try:
        import customtkinter  # noqa: F401
        return True
    except ImportError:
        pass
    py = sys.executable
    if py.lower().endswith('pythonw.exe'):
        py = py[:-len('pythonw.exe')] + 'python.exe'
    w = tk.Tk(); w.title(APP); w.geometry('420x110'); w.resizable(False, False)
    tk.Label(w, text='Instalando a aparência nova do ajudante…\nIsso leva alguns segundos e só acontece uma vez.',
             font=('Segoe UI', 10), justify='center').pack(expand=True)
    res = {}

    def run():
        try:
            res['rc'] = subprocess.run([py, '-m', 'pip', 'install', '--disable-pip-version-check', f'customtkinter=={CTK_VERSION}'],
                                       capture_output=True, timeout=600, creationflags=0x08000000 if IS_WIN else 0).returncode
        except Exception as e:
            res['rc'] = str(e)
        w.after(0, w.destroy)
    threading.Thread(target=run, daemon=True).start()
    w.mainloop()
    try:
        import customtkinter  # noqa: F401
        return True
    except ImportError:
        r = tk.Tk(); r.withdraw()
        messagebox.showerror(APP, 'Não consegui instalar um componente novo (customtkinter).\n\nAbra o arquivo "instalar.bat" da pasta do ajudante e depois abra o ajudante de novo.')
        r.destroy()
        return False


import atualizador as upd  # noqa: E402  (só usa a biblioteca padrão: funciona mesmo se o resto estiver quebrado)

if __name__ == '__main__' and upd.recover():   # o PC desligou no meio de uma atualização: já voltou a versão anterior
    upd.launch(sys.argv[1:])
    sys.exit(0)

if __name__ == '__main__' and not _ensure_ctk():
    sys.exit(1)

import customtkinter as ctk  # noqa: E402

import zima_worker as zw  # noqa: E402
import compressor as zc  # noqa: E402
import sysmon  # noqa: E402
import icone  # noqa: E402

LEVEL_NAMES = {k: v['nome'] for k, v in zw.LEVELS.items()}
NAME_TO_LEVEL = {v: k for k, v in LEVEL_NAMES.items()}

DEFAULTS = {
    'mode': 'auto',            # auto | fixo
    'fixed_level': 'medio',
    'busy_level': 'leve',      # enquanto você usa o PC
    'idle_level': 'maximo',    # com o PC parado
    'idle_minutes': 5,
    'pause_fullscreen': True,
    'pause_battery': True,
    'close_to_tray': True,
    'auto_update': True,       # baixar e instalar sozinho a versão nova que vem com o app
    'compress': True,          # comprimir os vídeos pedidos no app (nos níveis Médio e Máximo)
    'compress_gpu': True,      # usar a placa de vídeo para comprimir (bem mais rápido)
    # horário silencioso: no máximo este nível nesse intervalo (ex.: de noite, PC no quarto)
    'quiet': False, 'quiet_from': 23, 'quiet_to': 7, 'quiet_level': 'leve',
    'hwdec': True,             # ler os vídeos pela placa de vídeo
    'parallel': 8,             # vídeos/trechos lidos ao mesmo tempo (no Máximo)
    # aparência
    'theme': 'dark', 'accent': 'Roxo', 'scale': 1.0,
    'notify_compress': True, 'notify_errors': True, 'notify_library': True, 'notify_offline': False,
}

# ---------------------------------------------------------------- cores (claro, escuro)
ACCENTS = {  # (claro, escuro) — igual ao app web: mais escuro no claro para contraste sobre branco, mais vivo no escuro
    'Roxo': ('#6a48f0', '#7c5cff'), 'Azul': ('#1f5eff', '#3f7bff'),
}
ACCENT_HOVER = {
    'Roxo': ('#5837db', '#6a48f0'), 'Azul': ('#184fdc', '#2f68e8'),
}
SEG_LIGHT = {'Roxo': '#cfc4ff', 'Azul': '#bcd2ff'}  # opção escolhida no tema claro (o texto é escuro)
ACCENT_SOFT = {  # ícones e item escolhido no menu
    'Roxo': ('#6a48f0', '#a18bff'), 'Azul': ('#1f5eff', '#7fa8ff'),
}
# visual original do app: cinza-escuro liso ou claro neutro
BG = ('#ffffff', '#0f0f10')
SIDE = ('#ffffff', '#0f0f10')
CARD = ('#f1f1f4', '#1c1c1f')
CARD2 = ('#e5e5ea', '#2a2a2f')
BORDER = ('#dcdce2', '#2a2a2f')
TEXT = ('#18181b', '#f1f1f3')
MUTED = ('#65656f', '#a3a3ab')
GREEN, BLUE, RED, AMBER, GRAY, PINK, VIOLET, TEAL = '#22c55e', '#3b82f6', '#ef4444', '#f59e0b', '#8c93a8', '#ec4899', '#8b5cf6', '#14b8a6'
STATE_STYLE = {
    'starting': ('Iniciando…', GRAY, 'idle'), 'working': ('Analisando rostos', GREEN, 'working'),
    'idle': ('Tudo analisado', BLUE, 'idle'), 'offline': ('Sem conexão com o NAS', RED, 'offline'),
    'error': ('Erro', RED, 'offline'), 'paused': ('Pausado', GRAY, 'paused'), 'stopped': ('Parado', GRAY, 'paused'),
}
LEVEL_COLORS = {'pausado': GRAY, 'leve': TEAL, 'medio': AMBER, 'maximo': PINK}
LEVEL_HELP = {
    'pausado': 'Não usa o PC agora.',
    'leve': 'Usa pouco: um quadro por vez, descansando a maior parte do tempo e com prioridade mínima.',
    'medio': 'Uso moderado: trabalha cerca de 60% do tempo, com prioridade baixa. Comprime vídeos.',
    'maximo': 'Usa o que puder para terminar mais rápido (ainda com prioridade abaixo dos seus programas). Comprime vídeos.',
}
FONT = 'Segoe UI' if IS_WIN else None


# ---------------------------------------------------------------- o que o PC está fazendo (Windows)
def idle_seconds():
    """Há quanto tempo ninguém mexe no mouse/teclado."""
    if IS_WIN:
        try:
            import ctypes

            class LASTINPUTINFO(ctypes.Structure):
                _fields_ = [('cbSize', ctypes.c_uint), ('dwTime', ctypes.c_uint)]
            li = LASTINPUTINFO(); li.cbSize = ctypes.sizeof(li)
            if ctypes.windll.user32.GetLastInputInfo(ctypes.byref(li)):
                return max(0, (ctypes.windll.kernel32.GetTickCount() - li.dwTime) & 0xFFFFFFFF) / 1000.0
        except Exception:
            pass
        return 0.0
    # outros sistemas (testes): variável de ambiente ou xprintidle
    if os.environ.get('ZV_IDLE'):
        return float(os.environ['ZV_IDLE'])
    try:
        return int(subprocess.check_output(['xprintidle'], stderr=subprocess.DEVNULL)) / 1000.0
    except Exception:
        return 0.0


def fullscreen_busy():
    """Jogo, filme ou apresentação em tela cheia (o Windows chama de 'não incomodar')."""
    if not IS_WIN:
        return os.environ.get('ZV_FULLSCREEN') == '1'
    try:
        import ctypes
        state = ctypes.c_int(0)
        if ctypes.windll.shell32.SHQueryUserNotificationState(ctypes.byref(state)) == 0:
            return state.value in (2, 3, 4)  # ocupado em tela cheia / jogo Direct3D / modo apresentação
    except Exception:
        pass
    return False


def on_battery():
    if not IS_WIN:
        return os.environ.get('ZV_BATTERY') == '1'
    try:
        import ctypes

        class SPS(ctypes.Structure):
            _fields_ = [('ACLineStatus', ctypes.c_byte), ('BatteryFlag', ctypes.c_byte), ('BatteryLifePercent', ctypes.c_byte),
                        ('SystemStatusFlag', ctypes.c_byte), ('BatteryLifeTime', ctypes.c_ulong), ('BatteryFullLifeTime', ctypes.c_ulong)]
        s = SPS()
        if ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(s)):
            return s.ACLineStatus == 0 and s.BatteryFlag != -128  # 128 = sem bateria (desktop)
    except Exception:
        pass
    return False


# ---------------------------------------------------------------- atalhos e ícone no Windows
def startup_link():
    return os.path.join(os.environ.get('APPDATA', ''), r'Microsoft\Windows\Start Menu\Programs\Startup\Zima Video Ajudante.lnk')


def all_links():
    ap = os.environ.get('APPDATA', '')
    desk = os.path.join(os.environ.get('USERPROFILE', ''), 'Desktop')
    return [startup_link(), os.path.join(ap, r'Microsoft\Windows\Start Menu\Programs\Zima Video Ajudante.lnk'),
            os.path.join(desk, 'Zima Video Ajudante.lnk')]


def pythonw():
    exe = sys.executable
    w = os.path.join(os.path.dirname(exe), 'pythonw.exe')
    return w if os.path.exists(w) else exe


def set_startup(on):
    if not IS_WIN:
        return False
    link = startup_link()
    if not on:
        try: os.remove(link)
        except FileNotFoundError: pass
        return True
    ps = ("$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:ZV_LINK); $s.TargetPath=$env:ZV_PY; "
          "$s.Arguments='\"' + $env:ZV_APP + '\" --bandeja'; $s.WorkingDirectory=$env:ZV_DIR; $s.Description='Zima Video Ajudante'; "
          "if (Test-Path $env:ZV_ICO) { $s.IconLocation=$env:ZV_ICO + ',0' }; $s.Save()")
    env = dict(os.environ, ZV_LINK=link, ZV_PY=pythonw(), ZV_APP=os.path.join(HERE, 'ajudante.pyw'), ZV_DIR=HERE, ZV_ICO=icone.ICO_PATH)
    subprocess.run(['powershell', '-NoProfile', '-Command', ps], env=env, creationflags=zw.NOWINDOW, timeout=30)
    return os.path.exists(link)


def fix_link_icons():
    """Atalhos criados por versões antigas ficavam com o ícone do Python: troca pelo do ajudante (uma vez)."""
    links = [p for p in all_links() if os.path.exists(p)]
    if not IS_WIN or not links:
        return
    ps = ("foreach($p in ($env:ZV_LINKS -split '\\|')){ $s=(New-Object -ComObject WScript.Shell).CreateShortcut($p); "
          "$s.IconLocation=$env:ZV_ICO + ',0'; $s.Save() }")
    try:
        subprocess.run(['powershell', '-NoProfile', '-Command', ps], env=dict(os.environ, ZV_LINKS='|'.join(links), ZV_ICO=icone.ICO_PATH),
                       creationflags=zw.NOWINDOW, timeout=60)
    except Exception:
        pass


def set_app_id():
    if IS_WIN:
        try:
            import ctypes
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(APP_ID)
        except Exception:
            pass


def fmt_dur(sec):
    sec = int(sec or 0)
    if sec < 60:
        return f'{sec} s'
    if sec < 3600:
        return f'{sec // 60} min' + (f' {sec % 60:02d} s' if sec < 600 else '')
    if sec < 86400 * 2:
        return f'{sec // 3600} h {sec % 3600 // 60:02d} min'
    return f'{sec // 86400} dias {sec % 86400 // 3600} h'


def fmt_n(n):
    return f'{int(n or 0):,}'.replace(',', '.')


# ---------------------------------------------------------------- janela
class Seg(ctk.CTkSegmentedButton):
    """Botões de opção com mais espaço em volta do texto (o valor continua sem os espaços)."""
    PAD = '   '

    def __init__(self, parent, values, command=None, **kw):
        self._zv_cmd = command
        super().__init__(parent, values=[self.PAD + v + self.PAD for v in values], command=self._zv_cb, **kw)

    def _zv_cb(self, v):
        if self._zv_cmd:
            self._zv_cmd(v.strip())

    def get(self):
        return (super().get() or '').strip()

    def set(self, value, *a, **k):
        return super().set(self.PAD + value + self.PAD, *a, **k)


class App:
    HIST_FILE = os.path.join(HERE, 'historico.json')

    def __init__(self, root, start_hidden=False):
        self.root = root
        self.q = queue.Queue()
        self.cfg = zw.load_config()
        for k, v in DEFAULTS.items():
            self.cfg.setdefault(k, v)
        if self.cfg['accent'] not in ACCENTS:
            self.cfg['accent'] = 'Roxo'
        self.manual_pause = False
        self.state = {'state': 'starting'}
        self.server_progress = None
        self.tray = None
        self.helper = None
        self.comp = None
        self.last_level = None
        self.why = ''
        self.icon_state = None
        self.speed = None
        self.device = ''
        self.started = time.time()
        self.people_found = 0
        self.done_times = deque(maxlen=400)     # quando cada vídeo terminou (ritmo e previsão)
        self.log_lines = deque(maxlen=400)
        self.res_hist = {'cpu': deque([0] * 90, maxlen=90), 'gpu': deque([0] * 90, maxlen=90), 'mem': deque([0] * 90, maxlen=90)}
        self.last_res = {}
        self.page = 'painel'
        self.hist_filter = 'Tudo'
        self._loading = True
        self._notified = {}
        self.upd = {'stage': 'idle', 'msg': ''}  # atualização: idle | checking | available | downloading | ready | current | error
        self.restart = None                     # argumentos para reabrir na versão nova (None = fechar de verdade)

        ctk.set_appearance_mode({'dark': 'dark', 'light': 'light'}.get(self.cfg['theme'], 'system'))
        ctk.set_widget_scaling(float(self.cfg.get('scale') or 1.0))
        root.title(APP)
        root.minsize(900, 640)
        root.geometry('1120x780')
        root.protocol('WM_DELETE_WINDOW', self.on_close)
        self.set_window_icon(root)
        self.load_history(draw=False)
        self.build()
        self.load_form()
        self.draw_history()
        self._loading = False
        self.root.after(600, self.tick_resources)
        self.root.after(1000, self.tick_clock)
        self.start_tray()
        if start_hidden and self.tray:
            root.withdraw()
        self.root.after(200, self.poll)
        self.root.after(500, self.policy_tick)
        self.root.after(3000, self.upd_started)
        if IS_WIN and not self.cfg.get('icon_fixed'):
            self.cfg['icon_fixed'] = 1; self.save()
            threading.Thread(target=fix_link_icons, daemon=True).start()
        if not self.cfg.get('server') or not self.cfg.get('token'):
            if start_hidden:
                root.deiconify()
            self.root.after(400, lambda: self.connection_dialog(first=True))
        else:
            self.start_helper()

    # ================================================================ utilidades de aparência
    def ac_rgb(self):
        c = self.ac[1]  # destaque vivo sobre fundo preto do ícone
        return tuple(int(c[i:i + 2], 16) for i in (1, 3, 5))

    def set_window_icon(self, w, force=False):
        try:
            if IS_WIN and not force:
                w.iconbitmap(default=icone.ensure_ico()) if w is self.root else w.iconbitmap(icone.ICO_PATH)
            from PIL import ImageTk
            if force or not hasattr(self, '_icon_photo'):
                self._icon_photo = ImageTk.PhotoImage(icone.make_icon(64, accent=self.ac_rgb()))
            w.iconphoto(w is self.root, self._icon_photo)
        except Exception:
            pass

    @property
    def ac(self):
        return ACCENTS[self.cfg['accent']]

    @property
    def ac_hover(self):
        return ACCENT_HOVER[self.cfg['accent']]

    def dark(self):
        return ctk.get_appearance_mode() == 'Dark'

    def col(self, pair):
        return pair[1] if self.dark() else pair[0]

    def font(self, size=13, weight='normal'):
        return ctk.CTkFont(family=FONT, size=size, weight=weight) if FONT else ctk.CTkFont(size=size, weight=weight)

    def img(self, name, color=None, size=20):
        key = (name, color, size)
        cache = self.__dict__.setdefault('_imgs', {})
        if key not in cache:
            if color:
                rgb = tuple(int(color[i:i + 2], 16) for i in (1, 3, 5))
                im = icone.glyph(name, rgb, size * 2); cache[key] = ctk.CTkImage(im, im, size=(size, size))
            else:  # cor do texto secundário, uma para cada tema
                lt, dk = (tuple(int(c[i:i + 2], 16) for i in (1, 3, 5)) for c in MUTED)
                cache[key] = ctk.CTkImage(icone.glyph(name, lt, size * 2), icone.glyph(name, dk, size * 2), size=(size, size))
        return cache[key]

    def card(self, parent, **kw):
        return ctk.CTkFrame(parent, fg_color=CARD, corner_radius=12, **kw)

    def label(self, parent, text='', size=13, weight='normal', color=TEXT, **kw):
        return ctk.CTkLabel(parent, text=text, font=self.font(size, weight), text_color=color, anchor='w', justify='left', **kw)

    def bar(self, parent, color=None, height=10):
        b = ctk.CTkProgressBar(parent, height=height, corner_radius=height // 2, fg_color=CARD2, progress_color=color or self.ac)
        b.set(0)
        return b

    def seg(self, parent, values, command, **kw):
        return Seg(parent, values=values, command=command, font=self.font(12, 'bold'), height=32,
                   selected_color=(SEG_LIGHT[self.cfg['accent']], self.ac[1]),
                   selected_hover_color=(SEG_LIGHT[self.cfg['accent']], self.ac_hover[1]), fg_color=CARD2,
                   unselected_color=CARD2, unselected_hover_color=BORDER, text_color=TEXT, **kw)

    def switch(self, parent, text, var, command=None):
        return ctk.CTkSwitch(parent, text=text, variable=var, command=command or self.on_form, font=self.font(13), text_color=TEXT,
                             progress_color=self.ac, button_color=('#4b5263', '#ffffff'), button_hover_color=('#363b48', '#e6e8f0'),
                             fg_color=('#d5d9e3', '#3a3f52'), switch_width=42, switch_height=22)

    def option(self, parent, values, command, width=110):
        return ctk.CTkOptionMenu(parent, values=values, command=lambda v: command(), width=width, height=32, font=self.font(12),
                                 fg_color=CARD2, button_color=CARD2, button_hover_color=BORDER, text_color=TEXT,
                                 dropdown_font=self.font(12), corner_radius=10)

    def button(self, parent, text, command, primary=False, icon=None, **kw):
        if primary:
            return ctk.CTkButton(parent, text=text, command=command, font=self.font(13, 'bold'), height=36, corner_radius=12,
                                 fg_color=self.ac, hover_color=self.ac_hover, text_color='#ffffff', image=self.img(icon, '#ffffff', 16) if icon else None, **kw)
        return ctk.CTkButton(parent, text=text, command=command, font=self.font(13), height=36, corner_radius=12,
                             fg_color=CARD2, hover_color=BORDER, text_color=TEXT, image=self.img(icon, None, 16) if icon else None, **kw)

    def section(self, parent, title, icon, color):
        c = self.card(parent); c.pack(fill='x', pady=(0, 14))
        h = ctk.CTkFrame(c, fg_color='transparent'); h.pack(fill='x', padx=18, pady=(16, 6))
        self.badge(h, icon, color, 30).pack(side='left', padx=(0, 10))
        self.label(h, title, 15, 'bold').pack(side='left')
        body = ctk.CTkFrame(c, fg_color='transparent'); body.pack(fill='x', padx=18, pady=(2, 16))
        return body

    def _pil(self, key, make, size):
        cache = self.__dict__.setdefault('_imgs', {})
        if key not in cache:
            im = make(); cache[key] = ctk.CTkImage(im, im, size=(size, size))
        return cache[key]

    def gimg(self, icon, size=40, on=False):
        """Ícone chapado (igual ao app), um para cada tema: pequeno = só o desenho; grande = sobre um quadradinho liso."""
        ac2 = ACCENT_SOFT[self.cfg['accent']]
        key = ('flat', icon, ac2, size, on)
        cache = self.__dict__.setdefault('_imgs', {})
        if key not in cache:
            rgb = lambda c: tuple(int(c[i:i + 2], 16) for i in (1, 3, 5))  # noqa: E731
            if size <= 24:
                lt, dk = (icone.glyph(icon, rgb(c), size * 2) for c in (ac2 if on else MUTED))
            else:
                lt, dk = (icone.badge(icon, rgb(c), size * 2, rgb(t)) for c, t in zip(ac2, CARD2))
            cache[key] = ctk.CTkImage(lt, dk, size=(size, size))
        return cache[key]

    def badge(self, parent, icon, color=None, size=40, under=CARD):
        """Ícone chapado num rótulo (a cor de destaque vale para todos, como no app)."""
        return ctk.CTkLabel(parent, text='', width=size, height=size, fg_color='transparent', image=self.gimg(icon, size))

    def dot_img(self, color, size=12):
        rgb = tuple(int(color[i:i + 2], 16) for i in (1, 3, 5))
        return self._pil(('dot', color, size), lambda: icone.dot(rgb, size * 2), size)

    # ================================================================ montagem
    def build(self):
        self.shell = ctk.CTkFrame(self.root, fg_color=BG, corner_radius=0)
        self.shell.pack(fill='both', expand=True)
        self.shell.grid_columnconfigure(1, weight=1); self.shell.grid_rowconfigure(0, weight=1)
        self.build_sidebar()
        self.content = ctk.CTkFrame(self.shell, fg_color='transparent', corner_radius=0)
        self.content.grid(row=0, column=1, sticky='nsew')
        self.pages = {}
        for name, maker in (('painel', self.page_dashboard), ('historico', self.page_history), ('atividade', self.page_activity),
                            ('config', self.page_settings), ('aparencia', self.page_appearance)):
            self.pages[name] = maker()
        self.show_page(self.page)

    def build_sidebar(self):
        sb = ctk.CTkFrame(self.shell, fg_color=SIDE, corner_radius=0, width=230)
        sb.grid(row=0, column=0, sticky='nsw'); sb.grid_propagate(False); sb.pack_propagate(False)
        logo = ctk.CTkFrame(sb, fg_color='transparent'); logo.pack(fill='x', padx=16, pady=(18, 16))
        im = icone.make_icon(96, accent=self.ac_rgb())
        ctk.CTkLabel(logo, text='', image=ctk.CTkImage(im, im, size=(42, 42))).pack(side='left')
        t = ctk.CTkFrame(logo, fg_color='transparent'); t.pack(side='left', padx=(10, 0))
        self.label(t, 'Zima Video', 17, 'bold').pack(anchor='w')
        self.label(t, 'Ajudante do PC', 12, color=MUTED).pack(anchor='w')
        self.nav = {}
        for key, text, icon in (('painel', 'Painel', 'home'), ('historico', 'Histórico', 'history'), ('atividade', 'Atividade', 'log'),
                                ('config', 'Configurações', 'settings'), ('aparencia', 'Aparência', 'palette')):
            b = ctk.CTkButton(sb, text='  ' + text, anchor='w', height=44, corner_radius=10, font=self.font(14),
                              fg_color='transparent', hover_color=CARD2, text_color=TEXT, image=self.gimg(icon, 20),
                              command=lambda k=key: self.show_page(k))
            b.pack(fill='x', padx=10, pady=2)
            self.nav[key] = b
        # situação + botões, embaixo
        bottom = ctk.CTkFrame(sb, fg_color='transparent'); bottom.pack(side='bottom', fill='x', padx=10, pady=14)
        st = ctk.CTkFrame(bottom, fg_color=CARD2, corner_radius=14); st.pack(fill='x', pady=(0, 10))
        row = ctk.CTkFrame(st, fg_color='transparent'); row.pack(fill='x', padx=12, pady=(10, 0))
        self.side_dot = ctk.CTkLabel(row, text='', width=12, height=12, image=self.dot_img(GRAY)); self.side_dot.pack(side='left', padx=(0, 8))
        self.side_state = self.label(row, 'Iniciando…', 13, 'bold'); self.side_state.pack(side='left', fill='x')
        self.side_level = self.label(st, '', 12, color=MUTED, wraplength=180); self.side_level.pack(fill='x', padx=12, pady=(2, 0))
        self.side_up = self.label(st, '', 11, color=MUTED); self.side_up.pack(fill='x', padx=12, pady=(0, 10))
        self.btn_pause = ctk.CTkButton(bottom, text='Pausar', command=self.toggle_pause, height=40, corner_radius=12, font=self.font(14, 'bold'),
                                       fg_color=self.ac, hover_color=self.ac_hover, text_color='#ffffff', image=self.img('pause', '#ffffff', 16))
        self.btn_pause.pack(fill='x', pady=(0, 6))
        self.button(bottom, 'Abrir o Zima Video', self.open_web, icon='open').pack(fill='x')
        self.btn_upd = self.button(bottom, 'Atualizar o ajudante', self.upd_now, icon='download')   # só aparece quando há versão nova

    def show_page(self, key):
        self.page = key
        for k, p in self.pages.items():
            p.pack_forget()
        self.pages[key].pack(fill='both', expand=True)
        for k, b in self.nav.items():
            on = k == key
            ico = {'painel': 'home', 'historico': 'history', 'atividade': 'log', 'config': 'settings', 'aparencia': 'palette'}[k]
            b.configure(fg_color=CARD2 if on else 'transparent', text_color=TEXT, font=self.font(14, 'bold' if on else 'normal'),
                        image=self.gimg(ico, 20, on))

    def page_frame(self, title, subtitle=''):
        page = ctk.CTkScrollableFrame(self.content, fg_color='transparent', corner_radius=0,
                                      scrollbar_button_color=CARD2, scrollbar_button_hover_color=BORDER)
        inner = ctk.CTkFrame(page, fg_color='transparent'); inner.pack(fill='both', expand=True, padx=26, pady=(22, 10))
        head = ctk.CTkFrame(inner, fg_color='transparent'); head.pack(fill='x', pady=(0, 16))
        self.label(head, title, 26, 'bold').pack(anchor='w')
        sub = self.label(head, subtitle, 13, color=MUTED); sub.pack(anchor='w')
        page._zv_sub = sub; page._zv_head = head
        return page, inner

    # ---------------------------------------------------------------- Painel
    def page_dashboard(self):
        page, p = self.page_frame('Painel', '')
        self.dash_sub = page._zv_sub
        self.level_chip = ctk.CTkLabel(page._zv_head, text='', font=self.font(12, 'bold'), text_color='#ffffff', corner_radius=12, height=26, fg_color=GRAY)
        self.level_chip.place(relx=1.0, y=6, anchor='ne')

        # números da sessão
        grid = ctk.CTkFrame(p, fg_color='transparent'); grid.pack(fill='x', pady=(0, 14))
        self.stats = {}
        for i, (k, icon, color, title) in enumerate((('videos', 'film', VIOLET, 'Vídeos analisados'), ('people', 'people', BLUE, 'Pessoas encontradas'),
                                                     ('comp', 'compress', PINK, 'Vídeos comprimidos'), ('saved', 'disk', GREEN, 'Espaço economizado'))):
            grid.grid_columnconfigure(i, weight=1, uniform='s')
            c = self.card(grid); c.grid(row=0, column=i, sticky='nsew', padx=(0 if i == 0 else 7, 0 if i == 3 else 7))
            top = ctk.CTkFrame(c, fg_color='transparent'); top.pack(fill='x', padx=16, pady=(16, 0))
            self.badge(top, icon, color, 40).pack(side='left')
            v = self.label(top, '0', 26, 'bold'); v.pack(side='left', padx=(12, 0))
            self.label(c, title, 13, 'bold').pack(fill='x', padx=16, pady=(10, 0))
            s = self.label(c, 'nesta sessão', 11, color=MUTED, wraplength=190); s.pack(fill='x', padx=16, pady=(0, 14))
            self.stats[k] = (v, s)

        # biblioteca
        lib = self.card(p); lib.pack(fill='x', pady=(0, 14))
        h = ctk.CTkFrame(lib, fg_color='transparent'); h.pack(fill='x', padx=18, pady=(16, 8))
        self.badge(h, 'server', TEAL, 30).pack(side='left', padx=(0, 10))
        self.label(h, 'Biblioteca no NAS', 15, 'bold').pack(side='left')
        self.lib_pct = self.label(h, '', 15, 'bold', color=self.ac); self.lib_pct.pack(side='right')
        self.lib_bar = self.bar(lib, None, 14); self.lib_bar.pack(fill='x', padx=18)
        self.lib_txt = self.label(lib, 'Esperando o NAS…', 12, color=MUTED); self.lib_txt.pack(fill='x', padx=18, pady=(8, 16))

        # rostos e compressão lado a lado
        two = ctk.CTkFrame(p, fg_color='transparent'); two.pack(fill='x', pady=(0, 14))
        two.grid_columnconfigure((0, 1), weight=1, uniform='t')
        fc = self.card(two); fc.grid(row=0, column=0, sticky='nsew', padx=(0, 7))
        cc = self.card(two); cc.grid(row=0, column=1, sticky='nsew', padx=(7, 0))
        for frame, icon, color, title, key in ((fc, 'face', VIOLET, 'Reconhecimento de rostos', 'f'), (cc, 'compress', PINK, 'Compressão', 'c')):
            h = ctk.CTkFrame(frame, fg_color='transparent'); h.pack(fill='x', padx=18, pady=(16, 8))
            self.badge(h, icon, color, 30).pack(side='left', padx=(0, 10))
            self.label(h, title, 15, 'bold').pack(side='left')
            st = ctk.CTkLabel(h, text='', font=self.font(11, 'bold'), corner_radius=10, height=22, text_color='#ffffff', fg_color=GRAY)
            st.pack(side='right')
            name = self.label(frame, '', 13, 'bold', wraplength=360); name.pack(fill='x', padx=18)
            b = self.bar(frame, None, 10); b.pack(fill='x', padx=18, pady=(8, 6))
            info = self.label(frame, '', 12, color=MUTED, wraplength=360); info.pack(fill='x', padx=18, pady=(0, 16))
            setattr(self, f'{key}_state', st); setattr(self, f'{key}_name', name); setattr(self, f'{key}_bar', b); setattr(self, f'{key}_info', info)

        # uso do sistema
        sysc = self.card(p); sysc.pack(fill='x', pady=(0, 14))
        h = ctk.CTkFrame(sysc, fg_color='transparent'); h.pack(fill='x', padx=18, pady=(16, 10))
        self.badge(h, 'cpu', BLUE, 30).pack(side='left', padx=(0, 10))
        self.label(h, 'Uso do PC', 15, 'bold').pack(side='left')
        self.lbl_gpu_eng = self.label(h, '', 11, color=MUTED); self.lbl_gpu_eng.pack(side='right')
        g = ctk.CTkFrame(sysc, fg_color='transparent'); g.pack(fill='x', padx=18)
        g.grid_columnconfigure((0, 1), weight=1, uniform='m')
        self.res = {}
        for i, (k, label, icon, color) in enumerate((('cpu', 'Processador', 'cpu', BLUE), ('mem', 'Memória', 'disk', GREEN),
                                                      ('gpu', 'Placa de vídeo', 'gpu', VIOLET), ('vram', 'Memória da placa', 'gpu', AMBER))):
            cell = ctk.CTkFrame(g, fg_color=CARD2, corner_radius=12)
            cell.grid(row=i // 2, column=i % 2, sticky='nsew', padx=(0 if i % 2 == 0 else 6, 6 if i % 2 == 0 else 0), pady=(0, 10))
            top = ctk.CTkFrame(cell, fg_color='transparent'); top.pack(fill='x', padx=12, pady=(10, 4))
            ctk.CTkLabel(top, text='', image=self.gimg(icon, 20)).pack(side='left', padx=(0, 8))
            self.label(top, label, 12, 'bold').pack(side='left')
            val = self.label(top, '—', 12, 'bold', color=color); val.pack(side='right')
            b = self.bar(cell, color, 8); b.pack(fill='x', padx=12)
            sub = self.label(cell, '', 11, color=MUTED); sub.pack(fill='x', padx=12, pady=(2, 10))
            self.res[k] = (b, val, sub)
        leg = ctk.CTkFrame(sysc, fg_color='transparent'); leg.pack(fill='x', padx=18, pady=(4, 0))
        self.label(leg, 'Últimos 3 minutos', 12, 'bold').pack(side='left')
        for name, color in (('Processador', BLUE), ('Placa de vídeo', VIOLET), ('Memória', GREEN)):
            self.label(leg, f'●  {name}', 11, color=color).pack(side='right', padx=(10, 0))
        self.spark = tk.Canvas(sysc, height=110, highlightthickness=0, bd=0, bg=self.col(CARD))
        self.spark.pack(fill='x', padx=18, pady=(6, 16))
        self.spark.bind('<Configure>', lambda e: self.draw_spark())
        return page

    # ---------------------------------------------------------------- Histórico
    def page_history(self):
        page, p = self.page_frame('Histórico', 'Tudo o que este PC já fez (fica salvo entre uma abertura e outra).')
        row = ctk.CTkFrame(p, fg_color='transparent'); row.pack(fill='x', pady=(0, 14))
        self.hsum = {}
        for i, (k, title, color) in enumerate((('hoje', 'Hoje', VIOLET), ('semana', 'Últimos 7 dias', BLUE), ('tudo', 'Desde o começo', GREEN))):
            row.grid_columnconfigure(i, weight=1, uniform='h')
            c = self.card(row); c.grid(row=0, column=i, sticky='nsew', padx=(0 if i == 0 else 7, 0 if i == 2 else 7))
            self.label(c, title, 12, 'bold', color=color).pack(fill='x', padx=16, pady=(14, 2))
            v = self.label(c, '', 20, 'bold'); v.pack(fill='x', padx=16)
            s = self.label(c, '', 12, color=MUTED, wraplength=240); s.pack(fill='x', padx=16, pady=(0, 14))
            self.hsum[k] = (v, s)
        tools = ctk.CTkFrame(p, fg_color='transparent'); tools.pack(fill='x', pady=(0, 10))
        self.hseg = self.seg(tools, ['Tudo', 'Rostos', 'Compressão', 'Erros'], self.on_hist_filter); self.hseg.pack(side='left')
        self.hseg.set(self.hist_filter)
        self.button(tools, 'Limpar', self.clear_history, width=90).pack(side='right')
        self.hsearch = ctk.CTkEntry(tools, placeholder_text='Buscar vídeo…', width=220, height=32, corner_radius=10, fg_color=CARD2,
                                    border_color=BORDER, text_color=TEXT, font=self.font(12))
        self.hsearch.pack(side='right', padx=8)
        self.hsearch.bind('<KeyRelease>', lambda e: self.draw_history())
        box = self.card(p); box.pack(fill='both', expand=True)
        st = ttk.Style()
        try: st.theme_use('clam')
        except Exception: pass
        rh = int(30 * float(self.cfg.get('scale') or 1) * self._dpi())
        st.configure('Zv.Treeview', background=self.col(CARD), fieldbackground=self.col(CARD), foreground=self.col(TEXT), borderwidth=0,
                     rowheight=rh, font=(FONT or 'TkDefaultFont', 10))
        st.configure('Zv.Treeview.Heading', background=self.col(CARD2), foreground=self.col(MUTED), borderwidth=0, relief='flat',
                     font=(FONT or 'TkDefaultFont', 10, 'bold'), padding=(8, 6))
        st.map('Zv.Treeview', background=[('selected', self.col(self.ac))], foreground=[('selected', '#ffffff')])
        st.map('Zv.Treeview.Heading', background=[('active', self.col(BORDER))])
        st.layout('Zv.Treeview', [('Treeview.treearea', {'sticky': 'nswe'})])
        cols = ('quando', 'tipo', 'video', 'resultado', 'tempo')
        tv = ttk.Treeview(box, columns=cols, show='headings', height=16, style='Zv.Treeview')
        for c, label, w, anchor in (('quando', 'Quando', 100, 'w'), ('tipo', 'Tipo', 110, 'w'), ('video', 'Vídeo', 260, 'w'),
                                    ('resultado', 'Resultado', 300, 'w'), ('tempo', 'Tempo', 80, 'e')):
            tv.heading(c, text=label, anchor=anchor); tv.column(c, width=w, minwidth=50, anchor=anchor, stretch=(c in ('video', 'resultado')))
        sb = ctk.CTkScrollbar(box, command=tv.yview, button_color=CARD2, button_hover_color=BORDER); tv.configure(yscrollcommand=sb.set)
        tv.pack(side='left', fill='both', expand=True, padx=(10, 0), pady=10); sb.pack(side='right', fill='y', padx=4, pady=10)
        tv.tag_configure('erro', foreground=RED)
        tv.tag_configure('pulado', foreground=AMBER)
        tv.tag_configure('comp', foreground=self.col(TEXT))
        tv.tag_configure('odd', background=self.col(('#f6f7fb', '#17171e')))
        tv.bind('<Double-1>', lambda e: (lambda it: it and messagebox.showinfo(APP, '\n'.join(f'{h}: {v}' for h, v in zip(
            ('Quando', 'Tipo', 'Vídeo', 'Resultado', 'Tempo'), tv.item(it, 'values')))))(tv.focus()))
        self.tv = tv
        return page

    def _dpi(self):
        try:
            return float(self.root._get_window_scaling())
        except Exception:
            return 1.0

    # ---------------------------------------------------------------- Atividade
    def page_activity(self):
        page = ctk.CTkFrame(self.content, fg_color='transparent', corner_radius=0)
        head = ctk.CTkFrame(page, fg_color='transparent'); head.pack(fill='x', padx=26, pady=(22, 14))
        self.label(head, 'Atividade', 26, 'bold').pack(anchor='w')
        self.label(head, 'O que o ajudante está fazendo, em tempo real.', 13, color=MUTED).pack(anchor='w')
        self.button(head, 'Copiar tudo', self.copy_log, width=110).place(relx=1.0, y=4, anchor='ne')
        box = self.card(page); box.pack(fill='both', expand=True, padx=26, pady=(0, 22))
        self.log = ctk.CTkTextbox(box, font=ctk.CTkFont(family='Consolas' if IS_WIN else 'monospace', size=12), fg_color=CARD, text_color=TEXT,
                                  wrap='word', corner_radius=12, scrollbar_button_color=CARD2, scrollbar_button_hover_color=BORDER)
        self.log.pack(fill='both', expand=True, padx=8, pady=8)
        t = self.log._textbox
        t.tag_configure('ok', foreground=GREEN); t.tag_configure('err', foreground=RED); t.tag_configure('note', foreground=AMBER)
        t.tag_configure('time', foreground=self.col(MUTED)); t.tag_configure('comp', foreground=PINK)
        for line in list(self.log_lines):
            self._write_log(line)
        self.log.configure(state='disabled')
        return page

    # ---------------------------------------------------------------- Configurações
    def page_settings(self):
        page, p = self.page_frame('Configurações', 'Mudanças valem na hora e ficam salvas.')
        # --- uso do PC
        b = self.section(p, 'Quanto do PC o ajudante pode usar', 'bolt', AMBER)
        self.mode_seg = self.seg(b, ['Automático (recomendado)', 'Fixo'], lambda v: self.on_form()); self.mode_seg.pack(anchor='w', pady=(0, 12))
        self.fr_auto = ctk.CTkFrame(b, fg_color='transparent')
        r1 = ctk.CTkFrame(self.fr_auto, fg_color='transparent'); r1.pack(fill='x', pady=4)
        self.label(r1, 'Enquanto você usa o PC', 13).pack(side='left')
        self.busy_seg = self.seg(r1, ['Pausado', 'Leve', 'Médio'], lambda v: self.on_form()); self.busy_seg.pack(side='right')
        r2 = ctk.CTkFrame(self.fr_auto, fg_color='transparent'); r2.pack(fill='x', pady=4)
        self.label(r2, 'Quando o PC fica parado por', 13).pack(side='left')
        self.idle_seg = self.seg(r2, ['Médio', 'Máximo'], lambda v: self.on_form()); self.idle_seg.pack(side='right')
        self.label(r2, 'min, usar', 13).pack(side='right', padx=8)
        self.idle_min = self.option(r2, ['1', '2', '3', '5', '10', '15', '20', '30', '45', '60', '90', '120'], self.on_form, width=70)
        self.idle_min.pack(side='right')
        self.v_full = tk.BooleanVar(); self.v_batt = tk.BooleanVar()
        self.switch(self.fr_auto, 'Pausar em jogos, filmes e apresentações em tela cheia', self.v_full).pack(anchor='w', pady=(10, 4))
        self.switch(self.fr_auto, 'Pausar quando o notebook estiver na bateria', self.v_batt).pack(anchor='w', pady=4)
        self.fr_fixed = ctk.CTkFrame(b, fg_color='transparent')
        self.fixed_seg = self.seg(self.fr_fixed, [LEVEL_NAMES[k] for k in zw.LEVEL_ORDER], lambda v: self.on_form()); self.fixed_seg.pack(anchor='w')
        self.now_box = ctk.CTkFrame(b, fg_color=CARD2, corner_radius=12); self.now_box.pack(fill='x', pady=(14, 0))
        self.lbl_now = self.label(self.now_box, '', 13, 'bold'); self.lbl_now.pack(fill='x', padx=14, pady=(10, 0))
        self.lbl_help = self.label(self.now_box, '', 12, color=MUTED, wraplength=640); self.lbl_help.pack(fill='x', padx=14, pady=(0, 10))

        # --- horário silencioso
        b = self.section(p, 'Horário silencioso', 'clock', TEAL)
        self.label(b, 'Num horário escolhido (por exemplo de madrugada, com o PC no quarto), o ajudante usa no máximo o nível abaixo — mesmo com o PC parado.',
                   12, color=MUTED, wraplength=680).pack(fill='x', pady=(0, 10))
        self.v_quiet = tk.BooleanVar()
        self.switch(b, 'Ligar o horário silencioso', self.v_quiet).pack(anchor='w', pady=(0, 8))
        r = ctk.CTkFrame(b, fg_color='transparent'); r.pack(fill='x')
        hours = [f'{h:02d}:00' for h in range(24)]
        self.label(r, 'Das', 13).pack(side='left')
        self.q_from = self.option(r, hours, self.on_form, 90); self.q_from.pack(side='left', padx=8)
        self.label(r, 'às', 13).pack(side='left')
        self.q_to = self.option(r, hours, self.on_form, 90); self.q_to.pack(side='left', padx=8)
        self.label(r, 'usar no máximo', 13).pack(side='left', padx=(10, 8))
        self.q_level = self.seg(r, ['Pausado', 'Leve', 'Médio'], lambda v: self.on_form()); self.q_level.pack(side='left')

        # --- rostos
        b = self.section(p, 'Reconhecimento de rostos', 'face', VIOLET)
        r = ctk.CTkFrame(b, fg_color='transparent'); r.pack(fill='x', pady=4)
        self.label(r, 'Quadros analisados por vídeo', 13).pack(side='left')
        self.frames_seg = self.seg(r, ['Automático', '30', '48', '64', '96', '128'], lambda v: self.on_form()); self.frames_seg.pack(side='right')
        self.label(b, 'Mais quadros acham quem aparece pouco no vídeo, mas cada vídeo demora mais. Automático: 64 com placa de vídeo, 30 sem.',
                   12, color=MUTED, wraplength=680).pack(fill='x', pady=(0, 8))
        r = ctk.CTkFrame(b, fg_color='transparent'); r.pack(fill='x', pady=4)
        self.label(r, 'Trechos lidos ao mesmo tempo (no nível Máximo)', 13).pack(side='left')
        self.par_val = self.label(r, '', 13, 'bold', color=self.ac); self.par_val.pack(side='right', padx=(10, 0))
        self.par = ctk.CTkSlider(r, from_=1, to=12, number_of_steps=11, width=220, command=lambda v: self.on_form(),
                                 progress_color=self.ac, button_color=self.ac, button_hover_color=self.ac_hover, fg_color=CARD2)
        self.par.pack(side='right')
        self.v_hwdec = tk.BooleanVar()
        self.switch(b, 'Ler os vídeos pela placa de vídeo (mais rápido; desliga sozinho se der problema)', self.v_hwdec).pack(anchor='w', pady=(8, 0))

        # --- compressão
        b = self.section(p, 'Compressão', 'compress', PINK)
        self.v_comp = tk.BooleanVar(); self.v_compgpu = tk.BooleanVar()
        self.switch(b, 'Comprimir os vídeos pedidos no app (nos níveis Médio e Máximo)', self.v_comp).pack(anchor='w', pady=(0, 6))
        self.switch(b, 'Comprimir usando a placa de vídeo (bem mais rápido)', self.v_compgpu).pack(anchor='w')
        self.label(b, 'A qualidade, o formato e a economia mínima são escolhidos no app Zima Video (menu → Comprimir vídeos).',
                   12, color=MUTED, wraplength=680).pack(fill='x', pady=(8, 0))

        # --- conexão
        b = self.section(p, 'Conexão com o NAS', 'server', BLUE)
        self.conn_txt = self.label(b, '', 13, wraplength=680); self.conn_txt.pack(fill='x')
        self.conn_sub = self.label(b, '', 12, color=MUTED, wraplength=680); self.conn_sub.pack(fill='x', pady=(2, 10))
        r = ctk.CTkFrame(b, fg_color='transparent'); r.pack(fill='x')
        self.button(r, 'Alterar conexão…', self.connection_dialog, primary=True, icon='server').pack(side='left')
        self.button(r, 'Abrir o Zima Video', self.open_web, icon='open').pack(side='left', padx=8)

        # --- atualizações
        b = self.section(p, 'Atualizações', 'download', TEAL)
        self.v_upd = tk.BooleanVar()
        self.switch(b, 'Baixar e instalar sozinho as versões novas', self.v_upd).pack(anchor='w', pady=(0, 6))
        self.label(b, 'A versão nova vem do seu Zima Video, sempre que o app do NAS é atualizado. O ajudante espera terminar a compressão '
                      'e você não estar usando a janela, e então reabre sozinho. A configuração e o histórico continuam.',
                   12, color=MUTED, wraplength=680).pack(fill='x', pady=(0, 8))
        self.upd_txt = self.label(b, '', 13, wraplength=680); self.upd_txt.pack(fill='x', pady=(0, 10))
        self.upd_btn = self.button(b, 'Procurar atualização', self.upd_now, icon='download'); self.upd_btn.pack(anchor='w')
        self.upd_render()

        # --- Windows
        b = self.section(p, 'Windows', 'settings', GRAY)
        self.v_startup = tk.BooleanVar(value=IS_WIN and os.path.exists(startup_link()))
        sw = self.switch(b, 'Abrir junto com o Windows (escondido na bandeja)', self.v_startup, self.on_startup); sw.pack(anchor='w', pady=(0, 6))
        if not IS_WIN: sw.configure(state='disabled')
        self.v_tray = tk.BooleanVar()
        self.switch(b, 'Ao fechar a janela, continuar trabalhando na bandeja (perto do relógio)', self.v_tray).pack(anchor='w')
        return page

    # ---------------------------------------------------------------- Aparência
    def page_appearance(self):
        page, p = self.page_frame('Aparência', 'Deixe o ajudante do seu jeito.')
        b = self.section(p, 'Tema', 'palette', VIOLET)
        self.theme_seg = self.seg(b, ['Escuro', 'Claro', 'Igual ao Windows'], self.on_theme); self.theme_seg.pack(anchor='w')
        self.theme_seg.set({'dark': 'Escuro', 'light': 'Claro'}.get(self.cfg['theme'], 'Igual ao Windows'))

        b = self.section(p, 'Cor de destaque', 'palette', self.col(self.ac))
        row = ctk.CTkFrame(b, fg_color='transparent'); row.pack(anchor='w')
        for name, pair in ACCENTS.items():
            cell = ctk.CTkFrame(row, fg_color='transparent'); cell.pack(side='left', padx=(0, 14))
            on = name == self.cfg['accent']
            ctk.CTkButton(cell, text='✓' if on else '', width=44, height=44, corner_radius=22, fg_color=pair, hover_color=ACCENT_HOVER[name],
                          border_width=3 if on else 0, border_color=TEXT, font=self.font(18, 'bold'), text_color='#ffffff',
                          command=lambda n=name: self.on_accent(n)).pack()
            self.label(cell, name, 11, color=TEXT if on else MUTED).pack(pady=(4, 0))

        b = self.section(p, 'Tamanho da interface', 'settings', TEAL)
        self.scale_seg = self.seg(b, ['90%', '100%', '110%', '125%', '140%'], self.on_scale); self.scale_seg.pack(anchor='w')
        self.scale_seg.set(f'{round(float(self.cfg.get("scale") or 1) * 100)}%')

        b = self.section(p, 'Avisos na bandeja', 'warn', AMBER)
        self.label(b, 'Mensagens do Windows perto do relógio quando algo importante acontece.', 12, color=MUTED).pack(fill='x', pady=(0, 8))
        self.v_n = {}
        for k, text in (('notify_compress', 'Quando um vídeo terminar de ser comprimido'), ('notify_library', 'Quando todos os vídeos do NAS forem analisados'),
                        ('notify_errors', 'Quando um vídeo der erro'), ('notify_offline', 'Quando a conexão com o NAS cair')):
            v = tk.BooleanVar(value=bool(self.cfg.get(k))); self.v_n[k] = v
            self.switch(b, text, v).pack(anchor='w', pady=3)

        b = self.section(p, 'Sobre', 'home', GRAY)
        self.label(b, f'Zima Video — Ajudante · análise v{zw.ANALYSIS_VERSION}', 13, 'bold').pack(fill='x')
        self.label(b, f'Pasta: {HERE}', 12, color=MUTED, wraplength=680).pack(fill='x', pady=(2, 8))
        r = ctk.CTkFrame(b, fg_color='transparent'); r.pack(fill='x')
        self.button(r, 'Abrir a pasta do ajudante', lambda: self.open_path(HERE)).pack(side='left')
        self.button(r, 'Abrir o registro (ajudante.log)', lambda: self.open_path(os.path.join(HERE, 'ajudante.log'))).pack(side='left', padx=8)
        return page

    def open_path(self, p):
        try:
            if IS_WIN: os.startfile(p)  # noqa: S606
            else: subprocess.Popen(['xdg-open', p])
        except Exception as e:
            messagebox.showwarning(APP, str(e))

    # ================================================================ formulário
    def load_form(self):
        c = self.cfg
        self.mode_seg.set('Fixo' if c['mode'] == 'fixo' else 'Automático (recomendado)')
        self.busy_seg.set(LEVEL_NAMES.get(c['busy_level'], 'Leve'))
        self.idle_seg.set(LEVEL_NAMES.get(c['idle_level'], 'Máximo'))
        self.idle_min.set(str(c['idle_minutes']))
        self.v_full.set(bool(c['pause_fullscreen'])); self.v_batt.set(bool(c['pause_battery']))
        self.fixed_seg.set(LEVEL_NAMES.get(c.get('fixed_level', 'medio'), 'Médio'))
        self.v_quiet.set(bool(c['quiet'])); self.q_from.set(f'{int(c["quiet_from"]):02d}:00'); self.q_to.set(f'{int(c["quiet_to"]):02d}:00')
        self.q_level.set(LEVEL_NAMES.get(c['quiet_level'], 'Leve'))
        self.frames_seg.set(str(c['frames']) if c.get('frames') else 'Automático')
        self.par.set(int(c.get('parallel') or 8)); self.par_val.configure(text=str(int(c.get('parallel') or 8)))
        self.v_hwdec.set(bool(c.get('hwdec', True)))
        self.v_tray.set(bool(c['close_to_tray'])); self.v_upd.set(bool(c['auto_update']))
        self.v_comp.set(bool(c['compress'])); self.v_compgpu.set(bool(c['compress_gpu']))
        self.show_mode()
        self.render_connection()

    def show_mode(self):
        if self.mode_seg.get() == 'Fixo':
            self.fr_auto.pack_forget(); self.fr_fixed.pack(fill='x', before=self.now_box)
        else:
            self.fr_fixed.pack_forget(); self.fr_auto.pack(fill='x', before=self.now_box)

    def on_form(self):
        if self._loading:
            return
        c = self.cfg
        c['mode'] = 'fixo' if self.mode_seg.get() == 'Fixo' else 'auto'
        c['busy_level'] = NAME_TO_LEVEL.get(self.busy_seg.get(), 'leve')
        c['idle_level'] = NAME_TO_LEVEL.get(self.idle_seg.get(), 'maximo')
        try: c['idle_minutes'] = max(1, min(120, int(self.idle_min.get())))
        except ValueError: pass
        c['pause_fullscreen'] = bool(self.v_full.get()); c['pause_battery'] = bool(self.v_batt.get())
        c['fixed_level'] = NAME_TO_LEVEL.get(self.fixed_seg.get(), 'medio')
        c['quiet'] = bool(self.v_quiet.get()); c['quiet_from'] = int(self.q_from.get()[:2]); c['quiet_to'] = int(self.q_to.get()[:2])
        c['quiet_level'] = NAME_TO_LEVEL.get(self.q_level.get(), 'leve')
        fr = self.frames_seg.get()
        if fr.isdigit(): c['frames'] = int(fr)
        else: c.pop('frames', None)
        c['parallel'] = int(round(self.par.get())); self.par_val.configure(text=str(c['parallel']))
        c['hwdec'] = bool(self.v_hwdec.get())
        if self.helper and not c['hwdec']:
            self.helper.hwdec = False
        elif self.helper and c['hwdec'] and self.helper.hwdec_fail < 3:
            self.helper.hwdec = True
        c['close_to_tray'] = bool(self.v_tray.get())
        if bool(self.v_upd.get()) != bool(c.get('auto_update')):
            c['auto_update'] = bool(self.v_upd.get())
            if c['auto_update']: self.upd_check()
        c['compress'] = bool(self.v_comp.get()); c['compress_gpu'] = bool(self.v_compgpu.get())
        for k, v in getattr(self, 'v_n', {}).items():
            c[k] = bool(v.get())
        self.show_mode()
        self.save()
        self.policy_tick(once=True)

    def save(self):
        try: zw.save_config(self.cfg)
        except Exception: pass

    def on_startup(self):
        on = bool(self.v_startup.get())
        ok = set_startup(on)
        if on and not ok:
            self.v_startup.set(False)
            messagebox.showwarning(APP, 'Não consegui criar o atalho na pasta Inicializar do Windows.')

    # --- aparência: tema e cor mudam a janela toda (monta de novo, sem parar o trabalho)
    def on_theme(self, v):
        self.cfg['theme'] = {'Escuro': 'dark', 'Claro': 'light'}.get(v, 'system'); self.save()
        ctk.set_appearance_mode({'dark': 'dark', 'light': 'light'}.get(self.cfg['theme'], 'system'))
        self.root.after(50, self.rebuild)

    def on_accent(self, name):
        self.cfg['accent'] = name; self.save()
        self.set_window_icon(self.root, force=True)
        self.icon_state = None
        self.update_tray()
        self.root.after(10, self.rebuild)

    def on_scale(self, v):
        self.cfg['scale'] = int(v.rstrip('%')) / 100; self.save()
        ctk.set_widget_scaling(self.cfg['scale'])
        self.root.after(50, self.rebuild)

    def rebuild(self):
        self._loading = True
        page = self.page
        self.shell.destroy()
        self.build()
        self.load_form()
        self.show_page(page)
        self._loading = False
        self.draw_history(); self.render_state(); self.policy_tick(once=True); self.tick_clock(again=False)
        if self.last_res:
            self.render_resources(self.last_res)

    # ================================================================ decide o nível conforme o uso do PC
    def quiet_now(self):
        c = self.cfg
        if not c.get('quiet'):
            return False
        a, b, h = int(c['quiet_from']), int(c['quiet_to']), time.localtime().tm_hour
        if a == b:
            return False
        return a <= h < b if a < b else (h >= a or h < b)

    def decide(self):
        c = self.cfg
        if self.manual_pause:
            return 'pausado', 'pausado por você'
        if c['mode'] == 'fixo':
            level, why = c['fixed_level'], 'nível fixo'
        elif c['pause_fullscreen'] and fullscreen_busy():
            return 'pausado', 'jogo, filme ou apresentação em tela cheia'
        elif c['pause_battery'] and on_battery():
            return 'pausado', 'notebook na bateria'
        else:
            idle = idle_seconds()
            if idle >= c['idle_minutes'] * 60:
                level, why = c['idle_level'], f'PC parado há {int(idle // 60)} min'
            else:
                level, why = c['busy_level'], 'você está usando o PC'
        if self.quiet_now():
            q = c.get('quiet_level', 'leve')
            if zw.LEVEL_ORDER.index(level) > zw.LEVEL_ORDER.index(q):
                level, why = q, f'horário silencioso (até {int(c["quiet_to"]):02d}:00)'
        return level, why

    def policy_tick(self, once=False):
        if self.cfg.get('mode') not in ('auto', 'fixo'):
            self.cfg['mode'] = 'auto'
        level, why = self.decide()
        self.why = why
        if self.helper:
            self.helper.set_level(level)
        if self.comp:
            self.comp.set_level(level)
        info = zw.LEVELS[level]
        try:
            self.lbl_now.configure(text=f'Agora: {info["nome"]} — {why}', text_color=LEVEL_COLORS[level])
            self.lbl_help.configure(text=LEVEL_HELP[level])
            self.level_chip.configure(text=f'  Nível {info["nome"]}  ', fg_color=LEVEL_COLORS[level])
            self.side_level.configure(text=f'{info["nome"]} · {why}')
            self.dash_sub.configure(text=f'Agora: {info["nome"]} — {why}')
            self.btn_pause.configure(text='Continuar' if self.manual_pause else 'Pausar', image=self.img('play' if self.manual_pause else 'pause', '#ffffff', 16))
        except Exception:
            pass
        if level != self.last_level:
            self.last_level = level
            self.update_tray(); self.render_compress()
        if not once:
            self.root.after(2000, self.policy_tick)

    def toggle_pause(self):
        self.manual_pause = not self.manual_pause
        self.policy_tick(once=True); self.render_state()

    # ================================================================ ajudante
    def start_helper(self):
        if self.helper:
            self.helper.stop()
        self.helper = zw.Helper(self.cfg, on_event=lambda k, d: self.q.put((k, d)))
        level, _ = self.decide()
        self.helper.level = level
        self.helper.start()
        if self.comp:
            self.comp.stop()
        self.comp = zc.Compressor(self.cfg, on_event=lambda k, d: self.q.put((k, d)))
        self.comp.set_level(level)
        self.comp.start()
        self.render_connection()

    def poll(self):
        try:
            while True:
                kind, data = self.q.get_nowait()
                try:
                    self.handle(kind, data)
                except Exception as e:  # um erro de tela nunca para o trabalho
                    print('tela:', repr(e))
        except queue.Empty:
            pass
        self.root.after(200, self.poll)

    def handle(self, kind, data):
        if kind == 'log':
            self.add_log(data)
        elif kind == 'state':
            prev = self.state.get('state')
            self.state = data; self.render_state()
            if data.get('state') == 'offline' and prev != 'offline':
                self.notify('notify_offline', 'Sem conexão com o NAS. Vou tentando de novo sozinho.', once=600)
        elif kind == 'progress':
            self.f_prog = data['frames'] / max(1, data['total']); self.f_bar.set(self.f_prog)
            self.speed = data; self.render_state()
        elif kind == 'done':
            self.f_prog = 0; self.f_bar.set(0)
            self.people_found += int(data.get('people') or 0)
            self.done_times.append(time.time())
            self.add_history({'kind': 'faces', 'name': os.path.basename(data.get('path', '')), 'people': data.get('people'), 'ms': data.get('ms'), 'status': 'done'})
            self.render_state()
        elif kind == 'failed':
            self.add_history({'kind': 'faces', 'name': os.path.basename(data.get('path', '')), 'error': data.get('error'), 'status': 'failed'})
            self.notify('notify_errors', f'Erro ao analisar {os.path.basename(data.get("path", ""))}: {data.get("error", "")}'[:200])
        elif kind == 'cdone':
            self.add_history(dict(data, kind='compress')); self.render_state()
            if data.get('status') == 'done':
                self.notify('notify_compress', f'{data.get("name")} comprimido: {zc.fmt_size(data.get("before"))} → {zc.fmt_size(data.get("after"))}')
            elif data.get('status') == 'failed':
                self.notify('notify_errors', f'Erro ao comprimir {data.get("name")}: {data.get("error", "")}'[:200])
        elif kind == 'server':
            prev = self.server_progress
            self.server_progress = data; self.render_state()
            if prev and data.get('total') and data.get('done', 0) >= data['total'] > prev.get('done', 0):
                self.notify('notify_library', f'Todos os {fmt_n(data["total"])} vídeos do NAS foram analisados.')
        elif kind in ('compress', 'level'):
            self.render_state()
        elif kind == 'device':
            self.device = data; self.render_state(); self.render_connection()
        elif kind == 'upd':
            self.upd = data; self.upd_render()
            if data['stage'] == 'ready': self.upd_try()
        elif kind == 'cmd' and data in ('show', 'toggle_pause', 'quit'):
            getattr(self, data)()
        elif kind == 'pick':  # escolhido no menu da bandeja
            self.choose_level(data)

    def notify(self, key, msg, once=0):
        if not self.cfg.get(key) or not self.tray:
            return
        if once and time.time() - self._notified.get(key, 0) < once:
            return
        self._notified[key] = time.time()
        try: self.tray.notify(msg, APP)
        except Exception: pass

    # ================================================================ desenho do estado
    def render_state(self):
        s = self.state.get('state'); h = self.helper
        paused = bool(h and h.level == 'pausado')
        text, color, _ = STATE_STYLE.get(s, ('…', GRAY, 'idle'))
        if paused and s not in ('offline', 'error'):
            text, color = 'Pausado', GRAY
        self.side_state.configure(text=text); self.side_dot.configure(image=self.dot_img(color))
        # --- rostos
        short = {'Analisando rostos': 'Analisando', 'Tudo analisado': 'Em dia', 'Sem conexão com o NAS': 'Sem conexão'}.get(text, text)
        self.f_state.configure(text=f'  {short}  ', fg_color=color)
        sp = self.speed if s == 'working' else None
        if s == 'working' and not paused:
            self.f_name.configure(text=os.path.basename(self.state.get('path', '')))
        elif s in ('offline', 'error'):
            self.f_name.configure(text=self.state.get('msg', '')[:160])
        elif s == 'idle':
            self.f_name.configure(text='Todos os vídeos do NAS já foram analisados. Aguardando vídeos novos.')
        else:
            self.f_name.configure(text='')
        self.f_bar.set(getattr(self, 'f_prog', 0) if s == 'working' else 0)
        parts = []
        if sp:
            parts.append(f'{sp["frames"]} de {sp["total"]} pontos do vídeo · {sp["fps"]:.0f} quadros/s · análise ocupando {sp["busy"] * 100:.0f}% do tempo'
                         + (' (o resto é leitura dos vídeos pela rede)' if sp['busy'] < 0.6 and h and h.level == 'maximo' else ''))
        if h and h.device:
            parts.append(f'Usando: {h.device}' + (' · leitura pela placa de vídeo' if h.hwdec else ''))
        if h and h.done:
            recent = [t for t in self.done_times if time.time() - t < 3600]
            parts.append(f'Média: {self.avg_secs():.0f} s por vídeo' + (f' · {len(recent)} na última hora' if recent else ''))
        self.f_info.configure(text='\n'.join(parts) or ('Aguardando…' if not paused else 'Pausado — continua sozinho quando o nível permitir.'))
        # --- números
        hist_today = self.hist_totals(time.time() - self._since_midnight())
        hist_all = self.hist_totals(0)
        v, sub = self.stats['videos']
        v.configure(text=fmt_n(h.done if h else 0))
        sub.configure(text=f'nesta sessão\nhoje {fmt_n(hist_today["faces"])} · total {fmt_n(hist_all["faces"])}' + (f' · {h.failed} erro(s)' if h and h.failed else ''))
        v, sub = self.stats['people']
        v.configure(text=fmt_n(self.people_found))
        sub.configure(text=f'nesta sessão\nmédia de {self.people_found / max(1, h.done if h else 0):.1f} por vídeo' if h and h.done else 'nesta sessão\n ')
        cp = self.comp
        v, sub = self.stats['comp']
        v.configure(text=fmt_n(cp.done if cp else 0))
        sub.configure(text=f'nesta sessão\ntotal {fmt_n(hist_all["comp"])}' + (f' · {cp.skipped} sem ganho' if cp and getattr(cp, 'skipped', 0) else ''))
        v, sub = self.stats['saved']
        v.configure(text=zc.fmt_size(cp.saved if cp else 0) if cp and cp.saved else '0 GB')
        sub.configure(text=f'nesta sessão\ntotal {zc.fmt_size(hist_all["saved"])}')
        # --- biblioteca
        p = self.server_progress
        if p and p.get('total'):
            done, total = int(p.get('done', 0)), int(p.get('total', 0))
            self.lib_bar.set(done / total); self.lib_pct.configure(text=f'{done * 100 // total}%')
            left = max(0, total - done)
            rate = self.rate_per_hour()
            eta = f' · faltam {fmt_n(left)}' + (f', ~{fmt_dur(left / rate * 3600)} no ritmo atual ({rate:.0f} vídeos/h)' if rate and left else '') if left else ' · tudo pronto!'
            self.lib_txt.configure(text=f'{fmt_n(done)} de {fmt_n(total)} vídeos analisados{eta}')
        self.render_compress()
        self.update_tray()

    def avg_secs(self):
        rec = [h.get('ms') or 0 for h in self.history[-50:] if h.get('kind') == 'faces' and h.get('status') == 'done']
        return (sum(rec) / len(rec) / 1000) if rec else 0

    def rate_per_hour(self):
        t = [x for x in self.done_times if time.time() - x < 3600]
        if len(t) < 3:
            return 0
        span = max(60, time.time() - t[0])
        return len(t) / span * 3600

    def _since_midnight(self):
        lt = time.localtime()
        return lt.tm_hour * 3600 + lt.tm_min * 60 + lt.tm_sec

    def hist_totals(self, since):
        out = {'faces': 0, 'comp': 0, 'saved': 0, 'errors': 0, 'people': 0}
        for h in self.history:
            if h.get('at', 0) < since:
                continue
            if h.get('status') == 'failed':
                out['errors'] += 1
            elif h.get('kind') == 'faces':
                out['faces'] += 1; out['people'] += int(h.get('people') or 0)
            elif h.get('status') == 'done':
                out['comp'] += 1; out['saved'] += max(0, (h.get('before') or 0) - (h.get('after') or 0))
        return out

    def render_compress(self):
        cp = self.comp
        if not hasattr(self, 'c_state'):
            return
        if not self.cfg.get('compress', True):
            self.c_state.configure(text='  Desligada  ', fg_color=GRAY)
            self.c_name.configure(text='Compressão desligada')
            self.c_info.configure(text='Ligue em Configurações → Compressão.'); self.c_bar.set(0); return
        cur = cp.current if cp else None
        if cur:
            stage = {'comprimindo': 'Comprimindo', 'pausada': 'Pausada', 'enviando': 'Enviando para o NAS',
                     'medindo qualidade': 'Medindo a qualidade', 'preparando': 'Preparando'}.get(cur['stage'], cur['stage'])
            self.c_state.configure(text=f'  {stage}  ', fg_color=AMBER if cur['stage'] == 'pausada' else PINK)
            self.c_name.configure(text=cur['name'])
            self.c_bar.set((cur.get('pct') or 0) / 100)
            bits = [f'{cur.get("pct") or 0}%']
            if cur['stage'] == 'comprimindo':
                if cur.get('speed'): bits.append(f'{cur["speed"]} a velocidade do vídeo')
                if cur.get('eta') is not None: bits.append(f'falta ~{fmt_dur(cur["eta"])}')
            bits.append(f'{(cur.get("codec") or "").upper()} pela {cur["enc"]}')
            if cur.get('vmaf') is not None: bits.append(f'ajuste {cur.get("q")} → VMAF {cur["vmaf"]:.1f}')
            self.c_info.configure(text=' · '.join(bits) + ('\nPausada porque você está usando o PC.' if cur['stage'] == 'pausada' else ''))
        else:
            self.c_bar.set(0)
            ready = self.last_level in ('medio', 'maximo')
            self.c_state.configure(text='  Aguardando  ' if ready else '  Em espera  ', fg_color=BLUE if ready else GRAY)
            self.c_name.configure(text='Nenhum vídeo comprimindo agora')
            self.c_info.configure(text='Comprime os vídeos pedidos no app assim que houver algum na fila.' if ready
                                  else 'Só comprime nos níveis Médio ou Máximo (com o PC parado, no modo Automático).')

    def render_connection(self):
        if not hasattr(self, 'conn_txt'):
            return
        if self.cfg.get('server'):
            self.conn_txt.configure(text=f'Conectado a {self.cfg["server"]}')
            name = self.cfg.get('pc_name') or socket.gethostname()
            self.conn_sub.configure(text=f'Este PC aparece no app como “{name}”' + (f' · análise com {self.helper.device}' if self.helper and self.helper.device else ''))
        else:
            self.conn_txt.configure(text='Ainda não conectado')
            self.conn_sub.configure(text='No app Zima Video: menu ⋮ → Reconhecimento facial → “Conectar ajudante”.')

    def tick_clock(self, again=True):
        up = time.time() - self.started
        try: self.side_up.configure(text=f'Aberto há {fmt_dur(up)}')
        except Exception: pass
        if again:
            self.root.after(15000 if up > 600 else 5000, self.tick_clock)

    # ================================================================ uso do sistema
    def tick_resources(self):
        try:
            if not hasattr(self, 'mon'):
                self.mon = sysmon.SysMon()
            r = self.mon.read()
            self.last_res = r
            self.res_hist['cpu'].append(r.get('cpu') or 0); self.res_hist['mem'].append(r.get('mem') or 0)
            self.res_hist['gpu'].append((r.get('gpu') or {}).get('total') or 0)
            self.render_resources(r)
        except Exception as e:
            try: self.lbl_gpu_eng.configure(text=f'Uso do sistema indisponível: {e}')
            except Exception: pass
        self.root.after(2000, self.tick_resources)

    def render_resources(self, r):
        def setbar(k, pct, val, sub=''):
            bar, lab, s = self.res[k]; bar.set(max(0, min(100, pct or 0)) / 100); lab.configure(text=val); s.configure(text=sub)
        if 'cpu' in r:
            setbar('cpu', r['cpu'], f'{r["cpu"]:.0f}%', f'ajudante: {r.get("cpu_mine", 0):.0f}%')
            setbar('mem', r['mem'], f'{r["mem"]:.0f}%', f'ajudante: {sysmon.fmt_bytes(r.get("mem_mine"))} de {sysmon.fmt_bytes(r.get("mem_total"))}')
        else:
            setbar('cpu', 0, '—', 'instale o componente psutil'); setbar('mem', 0, '—')
        g = r.get('gpu')
        if g:
            mine = sum(g['mine'].values())
            setbar('gpu', g['total'], f'{g["total"]:.0f}%', f'ajudante: {min(100, mine):.0f}%')
            eng = [f'{sysmon.ENGINE_NAMES.get(k, k)} {v:.0f}%' for k, v in sorted(g['types'].items(), key=lambda x: -x[1]) if v >= 1 and k in sysmon.ENGINE_NAMES]
            self.lbl_gpu_eng.configure(text=(' · '.join(eng[:3])) if eng else 'placa de vídeo parada')
            if g.get('mem') is not None:
                tot = g.get('mem_total')
                if tot:
                    setbar('vram', g['mem'] * 100 / tot, sysmon.fmt_bytes(g['mem']), f'de {sysmon.fmt_bytes(tot)}' + (f' · {g["name"]}' if g.get('name') else ''))
                else:
                    setbar('vram', 0, sysmon.fmt_bytes(g['mem']), 'em uso agora')
        else:
            setbar('gpu', 0, '—', 'disponível só no Windows' if not sysmon.IS_WIN else 'sem contadores da placa neste Windows')
            setbar('vram', 0, '—'); self.lbl_gpu_eng.configure(text='')
        self.draw_spark()

    def draw_spark(self):
        c = getattr(self, 'spark', None)
        if not c or not c.winfo_exists():
            return
        c.configure(bg=self.col(CARD))
        c.delete('all')
        w, h = max(10, c.winfo_width()), max(10, c.winfo_height())
        grid = self.col(BORDER)
        for k in (0.25, 0.5, 0.75):
            c.create_line(0, h * k, w, h * k, fill=grid, dash=(2, 4))
        for key, color in (('mem', GREEN), ('gpu', VIOLET), ('cpu', BLUE)):
            vals = list(self.res_hist[key]); n = len(vals)
            pts = []
            for i, v in enumerate(vals):
                pts += [w * i / (n - 1), h - 3 - (h - 6) * max(0, min(100, v)) / 100]
            if key != 'mem':  # área preenchida suave
                c.create_polygon(*([0, h] + pts + [w, h]), fill=self._mix(color, self.col(CARD), 0.18), outline='')
            c.create_line(*pts, fill=color, width=2, smooth=True)

    @staticmethod
    def _mix(a, b, t):
        ca = [int(a[i:i + 2], 16) for i in (1, 3, 5)]; cb = [int(b[i:i + 2], 16) for i in (1, 3, 5)]
        return '#' + ''.join(f'{int(cb[i] + (ca[i] - cb[i]) * t):02x}' for i in range(3))

    # ================================================================ histórico
    def load_history(self, draw=True):
        try:
            with open(self.HIST_FILE, encoding='utf-8') as f:
                self.history = json.load(f)
        except Exception:
            self.history = []
        if draw:
            self.draw_history()

    def add_history(self, rec):
        rec['at'] = time.time()
        self.history.append(rec); self.history = self.history[-3000:]
        try:
            with open(self.HIST_FILE + '.tmp', 'w', encoding='utf-8') as f:
                json.dump(self.history, f, ensure_ascii=False)
            os.replace(self.HIST_FILE + '.tmp', self.HIST_FILE)
        except Exception:
            pass
        self.draw_history()

    def clear_history(self):
        if messagebox.askyesno(APP, 'Apagar o histórico deste PC?'):
            self.history = []
            try: os.remove(self.HIST_FILE)
            except Exception: pass
            self.draw_history()

    def on_hist_filter(self, v):
        self.hist_filter = v; self.draw_history()

    def draw_history(self):
        if not hasattr(self, 'tv'):
            return
        tv = self.tv
        tv.delete(*tv.get_children())
        f = self.hist_filter; q = (self.hsearch.get() or '').strip().lower()
        n = 0
        for h in reversed(self.history):
            if n >= 600:
                break
            failed = h.get('status') == 'failed'
            if (f == 'Rostos' and h.get('kind') != 'faces') or (f == 'Compressão' and h.get('kind') != 'compress') or (f == 'Erros' and not failed):
                continue
            if q and q not in (h.get('name') or '').lower():
                continue
            when = time.strftime('%d/%m %H:%M', time.localtime(h.get('at', 0)))
            tags = ['odd'] if n % 2 else []
            if h.get('kind') == 'faces':
                res = h['error'] if failed else f'{h.get("people", 0)} pessoa(s)'
                vals = (when, 'Rostos', h.get('name', ''), res, fmt_dur((h.get('ms') or 0) / 1000))
            else:
                st = h.get('status')
                if st == 'done':
                    b, a = h.get('before') or 0, h.get('after') or 0
                    res = f'{zc.fmt_size(b)} → {zc.fmt_size(a)}' + (f' (−{(1 - a / b) * 100:.0f}%' if b else ' (') + f', {(h.get("codec") or "").upper()}' + (f', VMAF {h["vmaf"]:.1f})' if h.get('vmaf') else ')')
                elif st == 'skipped':
                    res = h.get('note') or 'não ficou menor (mantido)'; tags.append('pulado')
                else:
                    res = h.get('error') or 'erro'
                vals = (when, 'Compressão', h.get('name', ''), res, fmt_dur(h.get('secs') or 0))
            if failed:
                tags.append('erro')
            tv.insert('', 'end', values=vals, tags=tuple(tags))
            n += 1
        now = time.time()
        for k, since in (('hoje', now - self._since_midnight()), ('semana', now - 7 * 86400), ('tudo', 0)):
            t = self.hist_totals(since)
            v, s = self.hsum[k]
            v.configure(text=f'{fmt_n(t["faces"])} vídeos')
            s.configure(text=f'{fmt_n(t["people"])} pessoas encontradas · {fmt_n(t["comp"])} comprimidos · {zc.fmt_size(t["saved"])} economizados'
                        + (f' · {t["errors"]} erro(s)' if t['errors'] else ''))

    # ================================================================ atividade
    def add_log(self, line):
        self.log_lines.append(line)
        if not hasattr(self, 'log'):
            return
        self.log.configure(state='normal')
        self._write_log(line)
        n = int(self.log._textbox.index('end-1c').split('.')[0])
        if n > 400: self.log._textbox.delete('1.0', f'{n - 400}.0')
        self.log.see('end'); self.log.configure(state='disabled')

    def _write_log(self, line):
        t = self.log._textbox
        ts, rest = (line[:9], line[9:]) if len(line) > 9 and line[2] == ':' and line[5] == ':' else ('', line)
        tag = 'ok' if rest.lstrip().startswith('✓') else 'err' if rest.lstrip().startswith('✗') or 'Erro' in rest[:12] else \
              'note' if rest.lstrip().startswith('•') else 'comp' if 'ompress' in rest[:40] or 'ompri' in rest[:40] else ''
        if ts:
            t.insert('end', ts, ('time',))
        t.insert('end', rest + '\n', (tag,) if tag else ())

    def copy_log(self):
        self.root.clipboard_clear(); self.root.clipboard_append('\n'.join(self.log_lines))

    def open_web(self):
        if self.cfg.get('server'): webbrowser.open(self.cfg['server'])

    # ================================================================ atualização (atualizador.py)
    def upd_started(self):
        """A janela abriu e está respondendo: confirma a versão nova (senão a anterior voltaria sozinha)."""
        st = upd.read_state(); v = upd.confirm()
        if v:
            self.add_log(time.strftime('%H:%M:%S ') + f'✓ Ajudante atualizado (versão {v})')
            self.tray_msg('Ajudante atualizado para a versão nova.')
        elif st.get('error'):
            self.add_log(time.strftime('%H:%M:%S ') + f'✗ A atualização não funcionou ({st["error"]}). Voltei para a versão anterior.')
            self.tray_msg('A atualização não funcionou. Voltei para a versão anterior.')
            upd.write_state(error='')
        self.root.after(15000, self.upd_loop)

    def upd_loop(self):
        self.upd_check()
        self.root.after(30 * 60000, self.upd_loop)

    def tray_msg(self, msg):
        try: self.tray.notify(msg, APP)
        except Exception: pass

    def upd_check(self, manual=False):
        """Procura (e baixa, se for para instalar) numa thread: a janela não congela."""
        if self.upd['stage'] in ('checking', 'downloading', 'ready') or not self.cfg.get('server') or not self.cfg.get('token'):
            return
        self.upd = {'stage': 'checking', 'msg': 'Procurando versão nova…'}; self.upd_render()
        auto = bool(self.cfg.get('auto_update'))

        def say(stage, msg, **kw):
            self.q.put(('upd', dict(kw, stage=stage, msg=msg)))

        def work():
            try:
                man = zw.api(self.cfg, 'GET', '/api/worker/version', timeout=30)
                n = upd.changed(man)
                if not n:
                    return say('current', f'Você está com a versão mais nova ({man["version"]}).')
                if not manual and upd.read_state().get('bad') == man['version']:
                    return say('available', 'Há uma versão nova, mas ela não abriu neste PC da última vez. Você pode tentar de novo.')
                if not manual and not auto:
                    return say('available', 'Há uma versão nova do ajudante.')
                say('downloading', 'Baixando a versão nova…')
                r = zw.SESSION.get(self.cfg['server'] + '/api/worker/update.zip', headers={'Authorization': 'Bearer ' + self.cfg['token']}, timeout=120)
                if r.status_code != 200:
                    raise RuntimeError(f'o NAS respondeu {r.status_code}')
                upd.stage(man, r.content)
                upd.install_requirements()
                say('ready', 'Versão nova baixada.', man=man, manual=manual)
            except Exception as e:
                old = str(e).startswith('404')
                say('error', 'O app do NAS ainda não entrega atualizações: atualize o Zima Video no ZimaOS.' if old else f'Não consegui atualizar: {e}'[:300])
        threading.Thread(target=work, daemon=True).start()

    def upd_wait(self):
        """Por que ainda não é uma boa hora para reabrir (vazio = pode)."""
        if self.comp and self.comp.current:
            return 'Versão nova baixada. Instala quando o vídeo que está sendo comprimido terminar.'
        if self.upd.get('manual'):
            return ''
        if self.root.state() == 'normal' and idle_seconds() < 120 and self.root.focus_displayof() is not None:
            return 'Versão nova baixada. Instala sozinha quando você sair desta janela.'
        return ''

    def upd_try(self):
        if self.upd['stage'] != 'ready':
            return
        if self.comp: self.comp.hold = True
        try: wait = self.upd_wait()
        except Exception: wait = 'Instala daqui a pouco.'
        if wait:
            if self.upd['msg'] != wait:
                self.upd['msg'] = wait; self.upd_render()
            self.root.after(5000, self.upd_try)
            return
        self.upd_install()

    def upd_install(self):
        try:
            upd.apply(self.upd['man'])
        except Exception as e:
            self.upd = {'stage': 'error', 'msg': f'Não consegui trocar os arquivos: {e}'[:300]}; self.upd_render()
            if self.comp: self.comp.hold = False
            return
        self.restart = [] if self.root.state() == 'normal' else ['--bandeja']
        self.quit()

    def upd_now(self):
        if self.upd['stage'] == 'ready':
            if self.comp and self.comp.current and not messagebox.askyesno(
                    APP, 'Um vídeo está sendo comprimido agora e vai recomeçar do início depois da atualização.\n\nAtualizar mesmo assim?'):
                return
            self.upd_install()
        else:
            self.upd_check(manual=True)

    def upd_render(self):
        s = self.upd['stage']
        self.upd_txt.configure(text=self.upd['msg'] or 'Procura sozinho a cada 30 minutos.', text_color=RED if s == 'error' else TEXT)
        self.upd_btn.configure(text='Atualizar agora' if s in ('available', 'ready') else 'Procurar atualização',
                               state='disabled' if s in ('checking', 'downloading') else 'normal')
        if s in ('available', 'ready'):
            self.btn_upd.pack(fill='x', pady=(6, 0))
        else:
            self.btn_upd.pack_forget()

    # ================================================================ conexão
    def connection_dialog(self, first=False):
        d = ctk.CTkToplevel(self.root); d.title('Conectar ao Zima Video'); d.transient(self.root); d.resizable(False, False)
        d.configure(fg_color=BG)
        d.after(250, lambda: self.set_window_icon(d))
        f = ctk.CTkFrame(d, fg_color='transparent'); f.pack(padx=24, pady=22)
        top = ctk.CTkFrame(f, fg_color='transparent'); top.pack(fill='x', pady=(0, 14))
        self.badge(top, 'server', BLUE, 40).pack(side='left', padx=(0, 12))
        tt = ctk.CTkFrame(top, fg_color='transparent'); tt.pack(side='left')
        self.label(tt, 'Conectar ao Zima Video', 18, 'bold').pack(anchor='w')
        self.label(tt, 'No app: menu ⋮ → Reconhecimento facial → “Conectar ajudante”\nmostra o endereço e gera o código.', 12, color=MUTED).pack(anchor='w')
        self.label(f, 'Endereço', 12, 'bold').pack(fill='x')
        e1 = ctk.CTkEntry(f, width=380, height=36, corner_radius=10, fg_color=CARD2, border_color=BORDER, text_color=TEXT, font=self.font(13))
        e1.pack(fill='x', pady=(2, 10)); e1.insert(0, self.cfg.get('server', 'http://'))
        self.label(f, 'Código', 12, 'bold').pack(fill='x')
        e2 = ctk.CTkEntry(f, width=380, height=36, corner_radius=10, fg_color=CARD2, border_color=BORDER, text_color=TEXT, font=self.font(13), show='•')
        e2.pack(fill='x', pady=(2, 6)); e2.insert(0, self.cfg.get('token', ''))
        msg = self.label(f, '', 12, color=RED, wraplength=380); msg.pack(fill='x', pady=(4, 0))

        busy = [False]

        def done(name, err):
            busy[0] = False
            if not d.winfo_exists():
                return
            if err is not None:
                msg.configure(text=f'Não consegui conectar: {err}', text_color=RED); return
            d.destroy()
            if name:
                self.cfg['pc_name'] = name; self.save()
            self.add_log(time.strftime('%H:%M:%S ') + f'Conectado. Este PC aparece no app como “{name}”.')
            self.start_helper()

        def ok():
            if busy[0]:
                return
            busy[0] = True
            msg.configure(text='Testando…', text_color=MUTED)
            server, token = e1.get(), e2.get()

            def work():  # o teste pode levar até 15 s: fora da janela, para ela não congelar
                try:
                    name, err = zw.check_connection(self.cfg, server, token), None
                except Exception as ex:
                    name, err = None, ex
                self.root.after(0, lambda: done(name, err))
            threading.Thread(target=work, daemon=True).start()

        b = ctk.CTkFrame(f, fg_color='transparent'); b.pack(fill='x', pady=(14, 0))
        self.button(b, 'Conectar', ok, primary=True, width=120).pack(side='right')
        self.button(b, 'Cancelar', d.destroy, width=100).pack(side='right', padx=8)
        d.bind('<Return>', lambda e: ok())
        d.after(150, lambda: (e1 if first else e2).focus_set())
        d.after(200, lambda: d.winfo_exists() and d.grab_set())

    # ================================================================ bandeja (perto do relógio)
    def start_tray(self):
        try:
            import pystray
        except Exception:
            return

        def level_item(k):
            def act(icon, item):
                self.q.put(('pick', k))
            return pystray.MenuItem(LEVEL_NAMES[k] if k != 'auto' else 'Automático', act,
                                    checked=lambda item, k=k: (self.cfg['mode'] == 'auto') if k == 'auto' else (self.cfg['mode'] == 'fixo' and self.cfg['fixed_level'] == k),
                                    radio=True)

        menu = pystray.Menu(
            pystray.MenuItem('Abrir', lambda i, it: self.q.put(('cmd', 'show')), default=True),
            pystray.MenuItem(lambda it: 'Continuar' if self.manual_pause else 'Pausar', lambda i, it: self.q.put(('cmd', 'toggle_pause'))),
            pystray.MenuItem('Uso do PC', pystray.Menu(*[level_item(k) for k in ('auto', 'leve', 'medio', 'maximo')])),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem('Sair', lambda i, it: self.q.put(('cmd', 'quit'))),
        )
        try:
            self.tray = pystray.Icon('zima_ajudante', icone.make_icon(64, 'working', accent=self.ac_rgb()), APP, menu)
            self.tray.run_detached()
        except Exception:
            self.tray = None

    def update_tray(self):
        if not self.tray:
            return
        s = self.state.get('state')
        st = 'offline' if s in ('offline', 'error') else 'paused' if (self.helper and self.helper.level == 'pausado') else 'working'
        lvl = LEVEL_NAMES.get(self.last_level or '', '')
        title = f'{APP}\n{self.side_state.cget("text")} · {lvl}'
        try:
            if st != self.icon_state:
                self.icon_state = st; self.tray.icon = icone.make_icon(64, st, accent=self.ac_rgb())
            self.tray.title = title[:120]
        except Exception:
            pass

    def choose_level(self, k):
        self._loading = True
        if k == 'auto':
            self.mode_seg.set('Automático (recomendado)')
        else:
            self.mode_seg.set('Fixo'); self.fixed_seg.set(LEVEL_NAMES[k])
        self._loading = False
        self.manual_pause = False
        self.on_form()

    def show(self):
        self.root.deiconify(); self.root.lift(); self.root.focus_force()

    def on_close(self):
        if self.tray and self.cfg.get('close_to_tray'):
            self.root.withdraw()
            if not self.cfg.get('told_tray'):
                self.cfg['told_tray'] = True; self.save()
                try: self.tray.notify('Continuo trabalhando aqui na bandeja. Clique no ícone para abrir.', APP)
                except Exception: pass
            return
        self.quit()

    def quit(self):
        if self.helper: self.helper.stop()
        if self.comp: self.comp.stop()
        if self.tray:
            try: self.tray.stop()
            except Exception: pass
        self.root.destroy()


def single_instance(app_queue_holder, wait=0):
    """Só uma cópia por vez: se já houver uma aberta, pede para ela aparecer e sai.
    wait: segundos esperando a versão antiga fechar (logo depois de uma atualização)."""
    end = time.time() + wait
    while True:
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            srv.bind(('127.0.0.1', SINGLE_PORT)); srv.listen(2)
            break
        except OSError:
            srv.close()
        if time.time() < end:
            time.sleep(0.5)
            continue
        try:
            with socket.create_connection(('127.0.0.1', SINGLE_PORT), timeout=2) as c:
                c.sendall(b'show')
        except Exception:
            pass
        return None

    def loop():
        while True:
            try:
                c, _ = srv.accept(); data = c.recv(16); c.close()
                if data == b'show' and app_queue_holder:
                    app_queue_holder[0].q.put(('cmd', 'show'))
            except Exception:
                if srv.fileno() < 0:
                    return
                time.sleep(1)
    threading.Thread(target=loop, daemon=True).start()
    return srv


def main():
    holder = []
    srv = single_instance(holder, wait=30 if '--atualizado' in sys.argv else 0)
    if srv is None:
        return
    set_app_id()   # antes de abrir a janela: a barra de tarefas usa o ícone do ajudante, não o do Python
    try: icone.ensure_ico()
    except Exception: pass
    root = ctk.CTk()
    app = App(root, start_hidden='--bandeja' in sys.argv)
    holder.append(app)
    root.mainloop()
    if app.restart is not None:   # atualizou: libera a porta, abre a versão nova e só sai quando ela confirmar
        for f in (lambda: srv.shutdown(socket.SHUT_RDWR), srv.close):
            try: f()
            except OSError: pass
        upd.launch_and_watch(app.restart)
        os._exit(0)


if __name__ == '__main__':
    main()
