"""
Clipboard Sync - Lightweight LAN clipboard sharing
Backend: Flask + Flask-SocketIO + pyperclip
"""

import socket
import threading
import time
import io
import sys

import pyperclip
from flask import Flask, render_template
from flask_socketio import SocketIO, emit

# Suppress Flask development server logs (cleaner terminal output)
import logging
log = logging.getLogger('werkzeug')
log.setLevel(logging.ERROR)

app = Flask(__name__)
app.config['SECRET_KEY'] = 'clipboard-sync-secret'

# threading async_mode works well on Windows without extra deps
socketio = SocketIO(app, cors_allowed_origins='*', async_mode='threading')

# Track connected phone clients
connected_clients = 0
client_lock = threading.Lock()

# Clipboard history (newest first), capped at 10 entries
clipboard_history = []
HISTORY_LIMIT = 10

# Loop-prevention: remember the last text we wrote ourselves
last_self_written = None


def get_local_ip():
    """Return the LAN IP address without actually opening a socket."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        # Connect to an external address; OS picks the right interface.
        # No packets are actually sent.
        s.connect(('8.8.8.8', 80))
        ip = s.getsockname()[0]
    except Exception:
        ip = '127.0.0.1'
    finally:
        s.close()
    return ip


def build_qr_terminal(url):
    """Render a small QR code to the terminal so a phone can scan it."""
    try:
        import qrcode
        qr = qrcode.QRCode(border=1)
        qr.add_data(url)
        qr.make(fit=True)
        f = io.StringIO()
        qr.print_ascii(out=f, invert=False)
        return f.getvalue()
    except ImportError:
        return "[qrcode module not installed - skipping terminal QR]"


def add_to_history(text):
    """Add a new clipboard entry, dedupe consecutive duplicates, cap at 10."""
    global clipboard_history
    if not text:
        return
    if clipboard_history and clipboard_history[0] == text:
        return
    clipboard_history.insert(0, text)
    if len(clipboard_history) > HISTORY_LIMIT:
        clipboard_history = clipboard_history[:HISTORY_LIMIT]


def monitor_clipboard():
    """Background thread: poll Windows clipboard and broadcast changes."""
    global last_self_written
    previous = ''
    try:
        previous = pyperclip.paste() or ''
    except Exception:
        previous = ''

    while True:
        try:
            current = pyperclip.paste() or ''
        except Exception:
            current = previous
            time.sleep(0.5)
            continue

        if current != previous:
            previous = current

            # Skip if this change was caused by our own write
            if current == last_self_written:
                last_self_written = None
                continue

            add_to_history(current)
            print(f"[clipboard] PC clipboard changed -> broadcasting ({len(current)} chars)")
            socketio.emit('clipboard_update', {
                'text': current,
                'source': 'pc'
            })
            socketio.emit('history_update', list(clipboard_history))

        time.sleep(0.4)  # 2.5 Hz polling


# --- Socket.IO events ---------------------------------------------------

@socketio.on('connect')
def handle_connect():
    global connected_clients
    with client_lock:
        connected_clients += 1
    print(f"[connect] phone connected ({connected_clients} total)")
    emit('connection_status', {'connected': True, 'clients': connected_clients})
    # Send current clipboard + history to the newly connected client
    try:
        current = pyperclip.paste() or ''
    except Exception:
        current = ''
    emit('clipboard_update', {'text': current, 'source': 'pc'})
    emit('history_update', list(clipboard_history))


@socketio.on('disconnect')
def handle_disconnect():
    global connected_clients
    with client_lock:
        connected_clients = max(0, connected_clients - 1)
    print(f"[disconnect] phone left ({connected_clients} total)")
    socketio.emit('connection_status', {'clients': connected_clients})


@socketio.on('send_to_pc')
def handle_send_to_pc(data):
    """Phone pressed Send -> write to Windows clipboard and broadcast."""
    global last_self_written
    text = (data or {}).get('text', '')
    if not text:
        return {'ok': False, 'error': 'No text provided'}

    try:
        last_self_written = text
        pyperclip.copy(text)
        add_to_history(text)
        print(f"[phone -> pc] received {len(text)} chars, copied to clipboard")
        # Notify other connected phones (so the sender's own UI stays in sync
        # via the broadcast too, even though it already knows the value)
        socketio.emit('clipboard_update', {'text': text, 'source': 'phone'})
        socketio.emit('history_update', list(clipboard_history))
        emit('send_ack', {'ok': True})
        return {'ok': True}
    except Exception as e:
        print(f"[error] could not write to clipboard: {e}")
        emit('send_ack', {'ok': False, 'error': str(e)})
        return {'ok': False, 'error': str(e)}


@socketio.on('clear_history')
def handle_clear_history():
    clipboard_history.clear()
    print("[history] cleared by phone")
    socketio.emit('history_update', list(clipboard_history))


# --- HTTP routes ---------------------------------------------------------

@app.route('/')
def index():
    ip = get_local_ip()
    return render_template('index.html', server_ip=ip)


if __name__ == '__main__':
    ip = get_local_ip()
    url = f'http://{ip}:5000'
    qr = build_qr_terminal(url)

    print('=' * 60)
    print('  Clipboard Sync - running on local network')
    print('=' * 60)
    print(f'  Open on your phone: {url}')
    print('-' * 60)
    print('  Scan this QR code from your phone camera:')
    try:
        print(qr)
    except UnicodeEncodeError:
        try:
            sys.stdout.buffer.write(qr.encode(sys.stdout.encoding or 'utf-8', errors='replace'))
            sys.stdout.write('\n')
            sys.stdout.flush()
        except Exception:
            print("[Warning: Could not display QR code on this terminal due to encoding constraints]")
    print('=' * 60)
    print('  Waiting for phones to connect...')
    print('  Press Ctrl+C to stop.')
    print('=' * 60)
    sys.stdout.flush()

    # Start clipboard monitor in background thread
    t = threading.Thread(target=monitor_clipboard, daemon=True)
    t.start()

    try:
        socketio.run(app, host='0.0.0.0', port=5000, allow_unsafe_werkzeug=True)
    except KeyboardInterrupt:
        print('\n[shutdown] stopping clipboard sync')