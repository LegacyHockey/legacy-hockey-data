"""Convert every LiveBarn goal clip referenced in highlights/*.json to an MP4
in highlights/clips/<clipId>.mp4 (skips clips already converted).
Run by .github/workflows/goal-clip-mp4.yml on GitHub's servers."""
import glob, json, os, re, subprocess, sys

def fix_audio_offset(dest):
    """Some LiveBarn clips have the audio and video stamped 30-40 s apart, so a 40 s clip
    plays as 1:20 on X with a frozen frame or silence. Line both tracks up at zero."""
    p = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_type,start_time',
                        '-of', 'csv=p=0', dest], capture_output=True, text=True).stdout
    starts = {}
    for line in p.split():
        kind, _, t = line.partition(',')
        try: starts[kind] = float(t)
        except ValueError: pass
    if 'audio' not in starts or abs(starts['audio'] - starts.get('video', 0)) < 1:
        return
    v, a, tmp = dest + '.v.mp4', dest + '.a.m4a', dest + '.tmp.mp4'
    steps = [
        ['ffmpeg', '-v', 'error', '-y', '-i', dest, '-map', '0:v:0', '-c', 'copy', v],
        ['ffmpeg', '-v', 'error', '-y', '-i', dest, '-map', '0:a:0', '-af', 'asetpts=PTS-STARTPTS',
         '-c:a', 'aac', '-b:a', '128k', a],
        ['ffmpeg', '-v', 'error', '-y', '-i', v, '-i', a, '-map', '0:v', '-map', '1:a', '-c', 'copy',
         '-movflags', '+faststart', tmp],
    ]
    ok = all(subprocess.run(c).returncode == 0 for c in steps) and os.path.getsize(tmp) > 10000
    if ok:
        os.replace(tmp, dest)
        print('lined up audio and video', dest)
    for f in (v, a, tmp):
        if os.path.exists(f):
            os.remove(f)


OUT = 'highlights/clips'
os.makedirs(OUT, exist_ok=True)
made = []
for path in sorted(glob.glob('highlights/*.json')):
    data = json.load(open(path))
    for g in data.get('goals', []):
        clip = g.get('clip')
        if not clip or clip.endswith('.mp4'):
            continue                      # no clip, or already an MP4 we host
        m = re.search(r'([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})', clip)
        if not m:
            continue
        cid = m.group(1)
        dest = f'{OUT}/{cid}.mp4'
        if os.path.exists(dest):
            continue
        base = clip.rsplit('/', 1)[0] if clip.startswith('http') else f'https://assetcdn.reactoo.com/liveBarn/{cid}'
        ok = False
        for name in ('master.m3u8', 'index.m3u8'):
            r = subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', f'{base}/{name}',
                                '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy',
                                '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', dest])
            if r.returncode == 0 and os.path.exists(dest) and os.path.getsize(dest) > 10000:
                ok = True
                break
        if ok:
            fix_audio_offset(dest)
            made.append(f"{cid} {data.get('matchup', '')} {g.get('label', '')}")
        else:
            if os.path.exists(dest):
                os.remove(dest)
            print('FAILED', cid, file=sys.stderr)
print('\n'.join(made) or 'nothing new')
