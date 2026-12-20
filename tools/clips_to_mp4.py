"""Convert every LiveBarn goal clip referenced in highlights/*.json to an MP4
in highlights/clips/<clipId>.mp4 (skips clips already converted).
Run by .github/workflows/goal-clip-mp4.yml on GitHub's servers."""
import glob, json, os, re, subprocess, sys

def fix_audio_offset(dest):
    """Some LiveBarn clips carry audio stamped ~40 s after the video, which makes a
    40 s clip play as 1:20 with a frozen frame on X. Re-base the audio to the video."""
    p = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_type,start_time',
                        '-of', 'csv=p=0', dest], capture_output=True, text=True).stdout
    starts = {}
    for line in p.split():
        kind, _, t = line.partition(',')
        try: starts[kind] = float(t)
        except ValueError: pass
    if 'audio' not in starts or abs(starts['audio'] - starts.get('video', 0)) < 1:
        return
    tmp = dest + '.tmp.mp4'
    r = subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', dest, '-map', '0:v:0', '-map', '0:a:0',
                        '-c:v', 'copy', '-af', 'asetpts=PTS-STARTPTS+0.1/TB', '-c:a', 'aac', '-b:a', '128k',
                        '-shortest', '-movflags', '+faststart', tmp])
    if r.returncode == 0 and os.path.getsize(tmp) > 10000:
        os.replace(tmp, dest)
        print('re-based audio', dest)
    elif os.path.exists(tmp):
        os.remove(tmp)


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
