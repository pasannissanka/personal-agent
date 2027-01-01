"""Opens the installed app, waits until its window says a text, prints what it says and ends the app.

    window.py <text>

Reads the window as a screen reader does, so it needs a display, a session bus and AT-SPI. Ends with 1 when the text does
not come within a minute.
"""
import subprocess
import sys
import time

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib  # noqa: E402


def words(node):
    """The names of the parts of the window, and its texts."""
    try:
        text = node.get_text_iface()
        found = [node.get_name(), Atspi.Text.get_text(text, 0, -1) if text else ""]
        children = [node.get_child_at_index(at) for at in range(node.get_child_count())]
    except GLib.Error:
        return []  # It went away meanwhile.
    return [said for said in found if said] + [
        said for child in children if child for said in words(child)
    ]


text = sys.argv[1]
app = subprocess.Popen(["hn-desktop"])
said = []
try:
    end = time.monotonic() + 60
    while text not in said and app.poll() is None and time.monotonic() < end:
        time.sleep(0.5)
        screen = Atspi.get_desktop(0)
        screen.clear_cache()  # Else the window stays as it was at the first look.
        said = words(screen)
finally:
    app.terminate()
    app.wait(20)
print("\n".join(said))
sys.exit(text not in said)
