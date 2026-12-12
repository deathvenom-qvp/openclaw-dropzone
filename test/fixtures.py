import os, sys
root = sys.argv[1]
def put(path, data=b""):
    path = os.path.join(root, path); os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f: f.write(data)
for i in range(3000): put(f"My Project [v2]/src/pkg{i % 40}/f{i}.txt", os.urandom(i % 5000))
put("My Project [v2]/.env", b"A=1\n"); put("My Project [v2]/.git/config", b"[core]\n")
put("My Project [v2]/app/route/page.tsx", b"x"); put("My Project [v2]/empty.txt")
put("My Project [v2]/README", b"upper"); put("My Project [v2]/readme", b"lower")
put("My Project [v2]/plans/é 日本 & 'q' #1.pdf", os.urandom(90000)); put("My Project [v2]/plans/" + "n" * 200 + ".txt", b"long")
put("My Project [v2]/plans/big.dwg", os.urandom(70 * 1048576 + 123)); put("My Project [v2]/zz/last-empty")
put("only-empty/a"); put("only-empty/b/c")
for n in range(3): put(f"medium/{n}.bin", os.urandom(60 * 1048576))
for n in range(3): put(f"toobig/{n}.bin", b""); os.truncate(f"{root}/toobig/{n}.bin", 90 * 1048576)
for n in range(10001): put(f"toomany/{n // 500}/{n}")
put("single.bin", os.urandom(30 * 1048576 + 7))
put("huge.bin"); os.truncate(f"{root}/huge.bin", 260 * 1048576) # over the 250 MB test cap
