#!/usr/bin/env python3
"""Pictures, icons and fonts of the web desktop (web/desktop/), taken from the original Windows XP files.

  tools/extract_desktop_art.py <luna.msstyles> <folder with files expanded from the XP ISO>

The ISO folder needs explorer.exe, shell32.dll, notepad.exe, mspaint.exe, winmine.exe, sol.exe, framd.ttf and
framdit.ttf (expand them with 7z from AMD64/*.EX_, *.DL_, *.TT_). Taskbar and Start menu parts come from the Blue
colour scheme of Luna; every state of a part becomes its own file (start-0.png, band-3.png ...)."""
import io
import os
import shutil
import struct
import sys

import pefile
from PIL import Image

msstyles, iso = sys.argv[1], sys.argv[2]
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'web', 'desktop')
os.makedirs(out, exist_ok=True)


def resources(path, kinds):
    pe = pefile.PE(path, fast_load=True)
    pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY['IMAGE_DIRECTORY_ENTRY_RESOURCE']])
    found = {}
    for kind in pe.DIRECTORY_ENTRY_RESOURCE.entries:
        if kind.id in kinds:
            for entry in kind.directory.entries:
                data = entry.directory.entries[0].data.struct
                found[(kind.id, entry.id if entry.id is not None else str(entry.name))] = pe.get_data(data.OffsetToData, data.Size)
    return found


def bitmap(data, key=(255, 0, 255)):
    """A BITMAP resource as RGBA: 32-bit ones keep their alpha, the others lose the key colour."""
    header = struct.unpack('<I', data[:4])[0]
    width, height = struct.unpack('<ii', data[4:12])
    bits = struct.unpack('<H', data[14:16])[0]
    if bits == 32:
        return Image.frombuffer('RGBA', (width, height), data[header:header + width * height * 4], 'raw', 'BGRA', 0, -1).copy()
    colours = struct.unpack('<I', data[32:36])[0] if bits <= 8 else 0
    if bits <= 8 and not colours:
        colours = 1 << bits
    image = Image.open(io.BytesIO(b'BM' + struct.pack('<IHHI', 14 + len(data), 0, 0, 14 + header + colours * 4) + data)).convert('RGBA')
    pixels = image.load()
    for y in range(image.size[1]):
        for x in range(image.size[0]):
            if pixels[x, y][:3] == key:
                pixels[x, y] = (0, 0, 0, 0)
    return image


def save_states(image, count, name):
    height = image.size[1] // count
    for state in range(count):
        image.crop((0, state * height, image.size[0], (state + 1) * height)).save(os.path.join(out, f'{name}-{state}.png'))


# ---- Luna (Blue): taskbar and Start menu ---------------------------------------------------------------
luna = {name: data for (_, name), data in resources(msstyles, {2}).items()}
parts = {  # bitmap: (file, states, transparent colour)
    'BLUE_STARTBUTTON_BMP': ('start', 3, (255, 0, 255)),
    'BLUE_TASKBANDBUTTON_BMP': ('band', 6, (255, 0, 255)),
    'BLUE_STARTGROUPTOOLBARBUTTON_BMP': ('group-button', 3, (255, 0, 0)),
    'BLUE_TASKBARBACKGROUND_BMP': ('taskbar', 1, (255, 0, 255)),
    'BLUE_TASKBARTRAY_BMP': ('tray', 1, (255, 0, 0)),
    'BLUE_TASKBANDFLASHBUTTON_BMP': ('band-flash', 1, (255, 0, 255)),
    'BLUE_STARTUSERPANEL_BMP': ('user-pane', 1, (255, 0, 255)),
    'BLUE_USERTILEBACKGROUND_BMP': ('user-picture', 1, (255, 0, 255)),
    'BLUE_STARTPANELMFUBACKGROUND_BMP': ('programs', 1, (255, 0, 255)),
    'BLUE_STARTPANELPLACESBACKGROUND_BMP': ('places', 1, (255, 0, 255)),
    'BLUE_STARTPANELMOREPROGBACKGROUND_BMP': ('more', 1, (255, 0, 255)),
    'BLUE_STARTPANELMOREPROGARROW_BMP': ('more-arrow', 1, (255, 0, 255)),
    'BLUE_STARTPANELMOREPROGARROWHOT_BMP': ('more-arrow-hot', 1, (255, 0, 255)),
    'BLUE_STARTPANELLOGOFFBACKGROUND_BMP': ('logoff', 1, (255, 0, 255)),
    'BLUE_STARTPROGRAMSSEPARATOR_BMP': ('programs-separator', 1, (255, 0, 255)),
    'BLUE_STARTPLACESSEPARATOR_BMP': ('places-separator', 1, (255, 0, 255)),
    'BLUE_STARTGROUPBACKGROUND_BMP': ('group', 1, (255, 0, 0)),
}
for resource, (name, count, key) in parts.items():
    image = bitmap(luna[resource], key)
    if count > 1:
        save_states(image, count, name)
    else:
        image.save(os.path.join(out, f'{name}.png'))


# ---- icons ----------------------------------------------------------------------------------------------
def icon(path, group, size):
    found = resources(path, {3, 14})
    directory = found[(14, group)]
    entries = []
    for index in range(struct.unpack('<H', directory[4:6])[0]):
        width, _, _, _, _, bits, _, number = struct.unpack('<BBBBHHIH', directory[6 + index * 14:20 + index * 14])
        entries.append((width or 256, bits, number))
    same = [entry for entry in entries if entry[0] == size]
    width, bits, number = max(same or entries, key=lambda entry: (entry[1], -abs(entry[0] - size)))
    data = found[(3, number)]
    ico = struct.pack('<HHH', 0, 1, 1) + struct.pack('<BBBBHHII', width % 256, width % 256, 0, 0, 1, bits, len(data), 22) + data
    image = Image.open(io.BytesIO(ico))
    image.size = (width, width)
    image = image.convert('RGBA')
    return image if width == size else image.resize((size, size), Image.LANCZOS)


def first_group(path):
    return sorted(name for kind, name in resources(path, {14}) if isinstance(name, int))[0]


shell32 = os.path.join(iso, 'shell32.dll')
icons = {  # file: (binary, icon group)
    'control-panel': (shell32, 137), 'help': (shell32, 24), 'log-off': (shell32, 45), 'turn-off': (shell32, 28),
    'windows-update': (shell32, 47), 'programs': (shell32, 20), 'program': (shell32, 3), 'display': (shell32, 270),
    'restart': (shell32, 290), 'info': (os.path.join(iso, 'explorer.exe'), 109),
    'notepad': (os.path.join(iso, 'notepad.exe'), None), 'paint': (os.path.join(iso, 'mspaint.exe'), None),
    'minesweeper': (os.path.join(iso, 'winmine.exe'), None), 'solitaire': (os.path.join(iso, 'sol.exe'), None),
}
for name, (path, group) in icons.items():
    for size in (16, 24, 32, 48):
        icon(path, group if group is not None else first_group(path), size).save(os.path.join(out, f'{name}-{size}.png'))

# The Windows flag of the Start button (explorer.exe, bitmap 143, 32-bit with alpha).
bitmap(resources(os.path.join(iso, 'explorer.exe'), {2})[(2, 143)]).save(os.path.join(out, 'flag.png'))

# Franklin Gothic: the "start" of the Start button and the user name of the Start menu.
for font in ('framd.ttf', 'framdit.ttf'):
    shutil.copy(os.path.join(iso, font), os.path.join(out, font))
print('web/desktop written')
