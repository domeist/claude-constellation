import restore

a = {"id": "a", "proc": "1:1", "cwd": "/", "name": "", "chrome": True}
saved = restore.merge({}, [a], 100)
assert restore.merge(saved, [], 200)["a"]["seen"] == 100          # closed chat is kept
assert list(restore.merge(saved, [{**a, "id": "b"}], 200)) == ["b"]  # /clear is not a close
assert restore.merge(saved, [], 100 + restore.KEEP) == {}         # old ones expire
cmd = restore.command({**a, "name": "x;y"})
assert cmd[-1] == "--chrome" and "x y" in cmd
print("ok")
