import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as VcsProcess from "../vcs/VcsProcess.ts";

// Runs as root, so that processes of other users count, containers included. Prints one JSON line.
// A process that ended holds nothing; anything else that cannot be read makes the answer unknown.
// It compares the files that programs hold with the files in the folder, not their names: a mount of a
// folder above, a chroot or a mount that was detached since gives a program other names for them.
const SCRIPT = String.raw`
import ctypes, errno, json, os, platform, re, shutil, stat, subprocess, sys
folder, proc = os.path.realpath(sys.argv[1]), "/proc"
def answer(**k): print(json.dumps(k)); sys.exit()
def attempt(what, but=()):
    try: return what()
    except OSError as e:
        if e.errno not in (errno.ENOENT, errno.ESRCH, *but): answer(unknown=f"{doing} could not be read ({e.strerror})")
def lines(path):
    with open(path, errors="surrogateescape") as f: return f.read().split("\n")[:-1]
def plain(path): return path.removesuffix(" (deleted)").removesuffix("//deleted")
def at(path, top): return path == top or path.startswith(top.rstrip("/") + "/")
def shown(text): return re.sub(r"\\([0-7]{3})", lambda m: chr(int(m[1], 8)), text)
def mounts(task):
    # {number of the mount: (drive, folder of the drive, mount point, layers of an overlay, number of the mount it is on, kind)}
    table = {}
    for line in lines(f"{proc}/{task}/mountinfo"):
        parts = line.split(" ")
        kind, _, options = parts[parts.index("-") + 1:][:3]
        layers = [re.sub(r"\\(.)", r"\1", layer) for option in options.split(",") if kind == "overlay" and re.match(r"(lowerdir|datadir|upperdir|workdir)\+?=", option)
                  for layer in re.split(r"(?<!\\):", shown(option.partition("=")[2])) if layer]
        table[parts[0]] = (parts[2], plain(shown(parts[3])), shown(parts[4]), layers, parts[1], kind)
    return table
def place(path, mount): return mount[0], mount[1].rstrip("/") + path[len(mount[2].rstrip("/")):] or "/"
# The mount table numbers a drive in its own way, on btrfs not as stat does.
# Mounts that hide others are in it too, so this can be more than one, never too few.
def places(path, table): return {place(path, mount) for mount in table.values() if at(path, mount[2])}
def hidden(path, table):
    # Whether a mount hides another on the way to a path: each has to be on the one before, at a point of its own.
    way = {number: mount for number, mount in table.items() if at(path, mount[2])}
    on = {mount[4] for mount in way.values()}
    return not len(way) == len(on) == len({mount[2] for mount in way.values()}) or len(on - {*way}) != 1
def steps(path, base):
    # Where a path leads below a root, with every link on the way.
    way, now, todo = [], "", path.split("/")
    while todo and len(way) < 40:
        name = todo.pop(0)
        if name in ("", "."): continue
        if name == "..": now = os.path.dirname(now).rstrip("/"); continue
        link = os.path.islink(f"{base}{now}/{name}") and attempt(lambda: os.readlink(f"{base}{now}/{name}"))
        if link:
            way.append(f"{now}/{name}")
            if link.startswith("/"): now = ""
            todo = link.split("/") + todo
        else: now = f"{now}/{name}"
    return None if todo else [*way, now or "/"]
def inside(spots): return any(drive == d and at(spot, s) for drive, spot in spots for d, s in home)
doing = "the mounts of this process"
here = attempt(lambda: mounts("self"))
if not here: answer(unknown=f"{doing} could not be read")
# What programs hold, by the drive and number of the file itself: a mount, a container or a chroot can give it any name.
held, mapped, views, done = {}, {}, set(), set()
known = dict(here) # Mounts whose points start at the top of their namespace.
def identity(path):
    # A network or user drive can refuse root. The folder is not on one: it is read below.
    st = attempt(lambda: os.stat(path), (errno.EACCES, errno.ESTALE, errno.ENOTCONN, errno.ENOTDIR, errno.ELOOP))
    return st and (st.st_dev, st.st_ino)
over, top = set(), folder # The folders above that an overlay would show together with this one.
while top not in {mount[2] for mount in here.values()}:
    top = os.path.dirname(top)
    over.add(identity(top))
def handle(link):
    # (drive and number of the file, number of the mount it was opened through, its path there)
    fd = os.open(link, os.O_PATH)
    try:
        st = os.fstat(fd)
        number = next(l.split()[1] for l in lines(f"{proc}/self/fdinfo/{fd}") if l.startswith("mnt_id:"))
        return (st.st_dev, st.st_ino), number, plain(os.readlink(f"{proc}/self/fd/{fd}"))
    finally: os.close(fd)
# Where the folder really is. Its name alone would also give a place on a drive that is hidden below its own.
found = attempt(lambda: handle(folder))
if not found or found[1] not in here or not at(found[2], here[found[1]][2]): answer(unknown="the folder is on no mounted drive")
home = {place(found[2], here[found[1]])}
def tasks(pid): return attempt(lambda: os.listdir(f"{proc}/{pid}/task")) or []
def lives(task): return attempt(lambda: os.readlink(f"{proc}/{task}/cwd")) is not None
def hold(link, user, pid):
    path = attempt(lambda: os.readlink(link))
    if path is None: return None, None
    if not path.startswith("/"): return path, None # A socket, a pipe and the like.
    if at(plain(path), folder): answer(use=user)
    key = identity(link)
    if key: held.setdefault(key, []).append((user, pid, link))
    return path, key
def look_at_mounts(task, user, root):
    # A process that is just ending answers with "invalid argument".
    table = attempt(lambda: mounts(task), (errno.EINVAL,))
    if table is None: return False
    if root == "/": known.update(table)
    for drive, source, point, layers, *_ in table.values():
        if at(point, folder) or inside([(drive, source)]): answer(use=f"a mount of {user}")
        for layer in layers:
            # Names are all that an overlay tells of its layers. Where a relative one started, or what a name meant
            # before something was mounted over it, nobody knows any more.
            found, spots, sure = set(), places(layer, table) | places(layer, here), None
            # The program's own view decides. Ours does when the path isn't in that at all, as for a container.
            for base, mounted in ((f"{proc}/{task}/root", table), ("", here)) if layer.startswith("/") else ():
                key, way = identity(base + layer), steps(layer, base)
                for path in way or (): spots |= places(path, mounted)
                covered = way is None or any(hidden(path, mounted) for path in way)
                if key: found.add(key)
                if sure is None and (key or covered): sure = not covered
            if found & over or inside(spots) or any(drive == d and at(s, spot) for drive, spot in spots for d, s in home):
                answer(use=f"a mount of {user}")
            for key in found: held.setdefault(key, []).append((f"a mount of {user}", None, None))
            if sure and ".." not in layer.split("/"): resolved.add((drive, layer))
            elif drive not in own: missing[drive, layer] = user
    return True
missing, resolved, kernel = {}, set(), ctypes.CDLL(None)
# In a container, what its own root lies on cannot be seen from inside, unless the folder came from outside as well.
roots = {mount[0] for mount in here.values() if mount[2] == "/"}
own = roots if all(mount[0] in roots or mount[5] == "tmpfs" for mount in here.values() if any(drive == mount[0] for drive, _ in home) and at(folder, mount[2])) else set()
def same(one, other, what):
    # Whether two threads share their folders and mounts (3) or their open files (2). Nearly all do, and asking is
    # much faster than looking at each. Where the kernel does not say, each is looked at.
    number = {"x86_64": 312, "aarch64": 272}.get(platform.machine())
    return number is not None and kernel.syscall(number, int(one), int(other), what, 0, 0) == 0
def scan(pid):
    """Notes what a process holds. False when a thread that it was read through ended meanwhile, and others go on."""
    user, whole = f"{(attempt(lambda: lines(f'{proc}/{pid}/comm')) or ['process'])[0]} ({pid})", True
    open_files, looked = [], []
    # A thread can have files, a folder and mounts of its own, and can go on when the first one has ended.
    for task in tasks(pid):
        if not any(same(other, task, 2) for other in open_files):
            names = attempt(lambda: os.listdir(f"{proc}/{task}/fd"))
            for n in names or []: hold(f"{proc}/{task}/fd/{n}", user, pid)
            if names: open_files.append(task)
        if any(same(other, task, 3) for other in looked): continue
        cwd, _ = hold(f"{proc}/{task}/cwd", user, pid)
        root, key = hold(f"{proc}/{task}/root", user, pid)
        if cwd is None or root is None: continue
        looked.append(task)
        # Programs in containers and sandboxes have mounts of their own, and one in a chroot sees only those below it.
        view = (attempt(lambda: os.readlink(f"{proc}/{task}/ns/mnt")), attempt(lambda: handle(f"{proc}/{task}/root")))
        if None in view: whole = False
        elif view not in views:
            if look_at_mounts(task, user, root): views.add(view)
            else: whole = False
    if looked:
        hold(f"{proc}/{looked[0]}/exe", user, pid)
        for line in attempt(lambda: lines(f"{proc}/{looked[0]}/maps")) or []:
            part = line.split(" ", 5)
            if len(part) < 6 or part[4] == "0": continue
            if at(plain(part[5].lstrip(" ")), folder): answer(use=user)
            mapped.setdefault(int(part[4]), []).append((user, pid, looked[0], part[0]))
    return whole and all(lives(task) for task in {*open_files, *looked}) or not any(lives(task) for task in tasks(pid))
for again in range(2): # Once more for what started meanwhile, perhaps from a process that has ended.
    for pid in os.listdir(proc):
        if not pid.isdigit() or pid in done: continue
        done.add(pid)
        doing = f"process {pid}"
        if not any(scan(pid) for attempts in range(5)): answer(unknown=f"{doing} changed all the time")
for layer, user in missing.items():
    if layer not in resolved: answer(unknown=f"a layer of an overlay of {user} could not be found")
def named_elsewhere(link, key):
    # Whether the program has the file by a name outside the folder, as packages have that copies share. Only its very
    # mount tells: the same name can lead elsewhere for another program.
    now, number, path = handle(link)
    return now == key and number in known and at(path, known[number][2]) and not inside([place(path, known[number])])
def gone(pid): return not any(lives(task) for task in tasks(pid))
def look(path, device, number):
    if (device, number) not in held and number not in mapped: return
    st = attempt(lambda: os.lstat(path))
    if st is None: return
    key = (st.st_dev, st.st_ino)
    holders = held.get(key, [])
    for user, pid, task, span in mapped.get(number, []):
        link = f"{proc}/{task}/map_files/" + "-".join(x.lstrip("0") or "0" for x in span.split("-"))
        # The same number can be another file on another drive.
        if identity(link) in (key, None): holders = [*holders, (user, pid, link)]
    for user, pid, link in holders:
        if link and not stat.S_ISDIR(st.st_mode):
            elsewhere = attempt(lambda: named_elsewhere(link, key))
            if elsewhere and st.st_nlink > 1 or elsewhere is None and gone(pid): continue
        answer(use=user)
doing, todo = "the folder", [folder]
while todo:
    path = todo.pop()
    st = attempt(lambda: os.lstat(path))
    if st is None: continue
    look(path, st.st_dev, st.st_ino)
    for entry in attempt(lambda: list(os.scandir(path))) or []:
        if entry.is_dir(follow_symlinks=False): todo.append(entry.path)
        else: look(entry.path, st.st_dev, entry.inode())
if shutil.which("docker"):
    # Stopped containers keep their mounts for the next start.
    for attempts in range(10): # Fails when one goes between the two questions.
        ids = subprocess.run(["docker", "ps", "-aq"], capture_output=True, text=True, timeout=60)
        if ids.returncode == 0 and not ids.stdout.split(): break
        containers = subprocess.run(["docker", "inspect", "--format", "{{.Name}}{{range .Mounts}}\t{{.Source}}{{end}}", *ids.stdout.split()], capture_output=True, text=True, timeout=120) if ids.returncode == 0 else ids
        if containers.returncode == 0:
            for line in containers.stdout.splitlines():
                container, *sources = line.split("\t")
                if any(inside(places(os.path.realpath(s), here)) for s in sources): answer(use=f"container {container.strip('/')}")
            break
    else: answer(unknown="containers could not be listed")
answer()
`;

const Answer = Schema.fromJsonString(
  Schema.Struct({ use: Schema.optional(Schema.String), unknown: Schema.optional(Schema.String) }),
);
const decodeAnswer = Schema.decodeUnknownEffect(Answer);

/**
 * Why `folder` counts as in use, or null: a process of any user works in it or has a file in it open
 * or mapped, or a container mounts it. When that cannot be found out, the folder counts as in use.
 */
export const folderInUse = Effect.fn("processUse.folderInUse")(function* (
  processes: VcsProcess.VcsProcess["Service"],
  folder: string,
  /** How to become root. Tests take this away. */
  asRoot: ReadonlyArray<string> = process.getuid?.() === 0 ? [] : ["sudo", "-n"],
) {
  if ((yield* HostProcess.Platform) !== "linux")
    return "use by other programs cannot be checked on this system";
  const [command, ...args] = [...asRoot, "/usr/bin/python3", "-I", "-c", SCRIPT, folder];
  return yield* processes
    .run({
      operation: "processUse.folderInUse",
      command: command!,
      args,
      cwd: "/",
      timeoutMs: 240_000,
    })
    .pipe(
      Effect.flatMap((output) => decodeAnswer(output.stdout.trim())),
      Effect.map(({ use, unknown }) =>
        unknown !== undefined
          ? `use by other programs is unknown: ${unknown}`
          : use === undefined
            ? null
            : `in use by ${use}`,
      ),
      Effect.catch((cause) =>
        Effect.logWarning("could not check what uses a worktree folder", { folder, cause }).pipe(
          Effect.as("use by other programs could not be checked"),
        ),
      ),
    );
});
