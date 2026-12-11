import glob, os, re, subprocess, sys, zipfile
home = os.path.expanduser('~')
cache = os.path.join(home, '.gradle', 'caches', 'modules-2', 'files-2.1')
def ver(v): return [int(x) if x.isdigit() else 0 for x in re.split(r'[.\-]', v)]
def art(group, name, version=None, ext='jar'):
    base = os.path.join(cache, group, name)
    if not os.path.isdir(base): return None
    for v in ([version] if version else sorted(os.listdir(base), key=ver, reverse=True)):
        for f in glob.glob(os.path.join(base, v, '*', f'{name}*.{ext}')):
            if not f.endswith(('-sources.jar', '-javadoc.jar')): return f
def need(*a, **k):
    p = art(*a, **k)
    if not p: sys.exit(f'missing {a} {k}')
    return p
K = 'org.jetbrains.kotlin'
stdlib = need(K, 'kotlin-stdlib', '2.2.20')
cor = need('org.jetbrains.kotlinx', 'kotlinx-coroutines-core-jvm')
compiler = [need(K, 'kotlin-compiler-embeddable', '2.2.20'), stdlib, cor]
for g, n, v in [(K, 'kotlin-script-runtime', '2.2.20'), (K, 'kotlin-reflect', None), (K, 'kotlin-daemon-embeddable', '2.2.20'),
                ('org.jetbrains.intellij.deps', 'trove4j', None), ('org.jetbrains', 'annotations', None)]:
    p = art(g, n, v) or art(g, n)
    if p: compiler.append(p)
cp = [os.path.join(os.environ['ANDROID_HOME'], 'platforms', 'android-36', 'android.jar'), stdlib, cor,
      need('org.jetbrains.kotlinx', 'kotlinx-coroutines-android')]
def aar(path, tag):
    out = os.path.abspath(f'.typecheck/jars/{tag}.jar')
    with zipfile.ZipFile(path) as z: open(out, 'wb').write(z.read('classes.jar'))
    cp.append(out)
aar('android/app/libs/veilxray.aar', 'veilxray')
for g, n in [('androidx.activity', 'activity'), ('androidx.activity', 'activity-ktx'), ('androidx.core', 'core'), ('androidx.core', 'core-ktx'),
             ('androidx.webkit', 'webkit'), ('androidx.browser', 'browser'), ('androidx.lifecycle', 'lifecycle-runtime-ktx'),
             ('androidx.lifecycle', 'lifecycle-runtime-android'), ('androidx.lifecycle', 'lifecycle-common-jvm'),
             ('androidx.lifecycle', 'lifecycle-runtime'), ('androidx.annotation', 'annotation-jvm'), ('androidx.core', 'core-viewtree')]:
    a = art(g, n, ext='aar')
    if a: aar(a, n)
    else:
        j = art(g, n)
        if j: cp.append(j)
        else: print('not cached:', g, n)
src = 'android/app/src/main/java/com/infinitum/veilvpn'
files = [os.path.join(src, f) for f in os.listdir(src) if f not in ('Ads.kt', 'Analytics.kt')] + glob.glob('.typecheck/stubs/*.kt')
r = subprocess.run(['java', '-cp', os.pathsep.join(compiler), 'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler',
    '-no-stdlib', '-no-reflect', '-jvm-target', '17', '-classpath', os.pathsep.join(cp), '-d', '.typecheck/out', *files])
print('kotlinc exit', r.returncode)
