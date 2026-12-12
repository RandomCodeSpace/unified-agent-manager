# Checking a change

When available, use `uam_repo` in the Thread's repository. Check `state` for
branch divergence and sibling edits. Consult `checks` before repeating slow
work and verify that earlier results cover the current change. Use `affected`
to select focused Go tests and run them in the returned `test_dir` if given.
