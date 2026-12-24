// Package ship holds what UAM knows of a Ship without a lock and without a
// Thread: which commands the owner's click allows (Limits), how the branch here
// stands to the request (Git.Follow), what comes next by the state of the request
// (Next), what the second model reads and answers (Git.Diff), and what the messages
// to the agent say.
//
// It is a library, not a feature (docs/adr/0008-feature-packages.md). Values go in
// and an answer comes out. It has no state, no route and no lock. It reads the
// repository through the functions that make a Git, and it brings commits from
// origin, but it moves no branch and no file: internal/web does that, while it
// holds the repository (beginWrite). The click, the changes of the saved record
// (store.WebShip, of which Next gets a copy), the queue, the permission request and
// the call of the model are there too (internal/web/ship.go).
//
// Allow, Overwrites, and all methods of Git that ask git, wait for the disk, a
// program or the network. So no caller holds Manager.mu.
package ship
