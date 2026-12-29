#!/usr/bin/env python3
"""Build the Tasks training walkthrough from Safari captures of the real UI.

The source captures use fictional staff and in-memory task data only.
Requires Pillow, ffmpeg and the standard macOS fonts.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageOps
import subprocess
import textwrap

root = Path(__file__).resolve().parents[1]
source = root / 'training/task-guide-source'
media = root / 'training/media'
tmp = Path('/tmp/gmt-task-guide-build')
media.mkdir(parents=True, exist_ok=True)
tmp.mkdir(parents=True, exist_ok=True)
font = '/System/Library/Fonts/Supplemental/Arial.ttf'
bold = '/System/Library/Fonts/Supplemental/Arial Bold.ttf'
slides = [
 ('01-board.jpg', 'Open Tasks from Tools. The coloured notes show different task groups, and assigned work is highlighted.', .56),
 ('02-form.jpg', 'Select New task to open the task form.', .38),
 ('03-details.jpg', 'Enter a clear title and the details of the work. The preview updates as you type.', .38),
 ('04-assigned.jpg', 'Choose the assignee and task group. Add a due date or priority when needed.', .38),
 ('05-save.jpg', 'Review the details, then select Save task. This demonstration uses fictional information.', .72),
 ('06-saved.jpg', 'The task appears on the board. Use the progress control to update it; the creator, assignee or an administrator can edit or delete it.', .56),
]
for i, (filename, caption, centre) in enumerate(slides):
    image = Image.open(source / filename).convert('RGB')
    image = ImageOps.fit(image, (1280, 570), Image.Resampling.LANCZOS, centering=(.5, centre))
    canvas = Image.new('RGB', (1280, 720), '#123c24')
    canvas.paste(image, (0, 0))
    draw = ImageDraw.Draw(canvas)
    draw.rounded_rectangle((16, 12, 405, 48), 6, fill='#123c24')
    draw.text((28, 20), 'TRAINING EXAMPLE  •  FICTIONAL DATA', font=ImageFont.truetype(bold, 17), fill='white')
    lines = textwrap.wrap(caption, 84)
    for line_no, line in enumerate(lines):
        draw.text((40, 590 + line_no * 34), line, font=ImageFont.truetype(bold, 25), fill='white')
    canvas.save(tmp / f'{i}.png')
    if i == 0:
        canvas.save(media / 'task-guide.png')
    duration = max(4.0, len(caption.split()) / 2.4 + 1.0)
    subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-y','-loop','1','-framerate','25','-i',str(tmp/f'{i}.png'),'-t',str(duration),'-vf','format=yuv420p','-c:v','libx264','-preset','veryfast','-crf','22','-an','-movflags','+faststart',str(tmp/f'{i}.mp4')],check=True)
(tmp/'list.txt').write_text(''.join(f"file '{tmp}/{i}.mp4'\n" for i in range(len(slides))))
subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-y','-f','concat','-safe','0','-i',str(tmp/'list.txt'),'-c','copy','-movflags','+faststart',str(media/'gmt-training-task-guide.mp4')],check=True)
print('Generated silent Tasks walkthrough from Safari captures with fictional data')
