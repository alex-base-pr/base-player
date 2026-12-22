"""Only H.264 variants up to 720p30 reach the receiver's HLS player.

The master playlist is filtered before UxPlay chooses its language and builds
its media table (airplay/native/mgu_hls_filter.h). Applied after the other
http_handlers.h patches. GPL-3.0-or-later.
"""
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def once(text, old, new):
    if text.count(old) != 1:
        raise RuntimeError('Unexpected HLS filter source: ' + old[:80])
    return text.replace(old, new)


CALL = '''            {
                int mgu_kept = 0, mgu_total = 0;
                playlist = mgu_hls_filter(playlist, &mgu_kept, &mgu_total);
                if (mgu_total && mgu_kept == 0)
                    logger_log(raop->logger, LOGGER_INFO, "MGU_HLS_FILTER no H.264 variant among %d; playlist unchanged", mgu_total);
                else if (mgu_kept < mgu_total)
                    logger_log(raop->logger, LOGGER_INFO, "MGU_HLS_FILTER kept %d of %d variants (H.264, <=720p30)", mgu_kept, mgu_total);
            }
            playlist = select_master_playlist_language(airplay_video, playlist);'''


def patch(source):
    shutil.copy2(ROOT / 'airplay/native/mgu_hls_filter.h', source / 'lib/mgu_hls_filter.h')
    path = source / 'lib/http_handlers.h'
    text = path.read_text()
    text = once(text, '            playlist = select_master_playlist_language(airplay_video, playlist);', CALL)
    text = '#include "mgu_hls_filter.h"\n' + text
    path.write_text(text)
