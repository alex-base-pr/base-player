"""patch_identity.py on the pinned UxPlay: default AppleTV5,4 / 366.0, the
environment selects another identity, raop.c's Server header follows.
Usage: test_identity.py [UPSTREAM_DIR] (default .local/airplay/UxPlay)."""
import os, shutil, subprocess, sys, tempfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from patch_identity import patch

ROOT = Path(__file__).resolve().parents[2]
upstream = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / '.local/airplay/UxPlay'
with tempfile.TemporaryDirectory() as tmp:
    source = Path(tmp) / 'src'
    (source / 'lib').mkdir(parents=True)
    shutil.copy2(upstream / 'lib/raop.c', source / 'lib/raop.c')
    patch(upstream, source)
    raop = (source / 'lib/raop.c').read_text()
    assert '"Server", mgu_identity_server())' in raop and 'AirTunes/"GLOBAL_VERSION' not in raop
    try:
        patch(upstream, source)
        raise SystemExit('a second raop.c patch must fail, not apply twice')
    except RuntimeError:
        pass
    prog = Path(tmp) / 't.c'
    prog.write_text('#include <string.h>\n#include "global.h"\n'
                    'int main(void){printf("%s|%s|%s|%zu\\n", GLOBAL_MODEL, GLOBAL_VERSION, mgu_identity_server(), strlen(GLOBAL_MODEL));return 0;}\n')
    exe = Path(tmp) / 't'
    subprocess.run(['cc', '-Wall', '-Werror', '-I', str(source / 'lib'), str(prog), '-o', str(exe)], check=True)
    run = lambda env: subprocess.check_output([str(exe)], env=env, text=True).strip()
    base = {k: v for k, v in os.environ.items() if k not in ('MGU_MODEL', 'MGU_SRCVERS')}
    assert run(base) == 'AppleTV5,4|366.0|AirTunes/366.0|10', run(base)
    classic = dict(base, MGU_MODEL='AppleTV3,2', MGU_SRCVERS='220.68')
    assert run(classic) == 'AppleTV3,2|220.68|AirTunes/220.68|10', run(classic)
    assert run(dict(base, MGU_MODEL='', MGU_SRCVERS='x' * 40)) == 'AppleTV5,4|366.0|AirTunes/366.0|10'
print('identity patch: ok')
