package store

import (
	"bytes"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"reflect"
	"slices"
	"sync"
	"time"
)

// snapshot is the state file as a load of it returns it, kept so the next
// load or update of an unchanged file decodes nothing. It is never changed
// once stored, so a later snapshot shares the parts that stayed the same.
type snapshot struct {
	// file is the state file when it was read or written, and key the custom
	// model key file (nil: none), which the decrypted keys in cfg depend on.
	file, key os.FileInfo
	cfg       Config
	// recs holds, for the session records a save by this Store encoded, their
	// JSON as the file has it. Session records hold no custom model keys:
	// those are in the settings, which every save seals and encodes anew.
	recs map[string][]byte
}

// racy is longer than the coarsest modification time of a file system (FAT:
// 2 s). A file changed within it can change again, at the same size, without
// its modification time showing it.
const racy = 2 * time.Second

func stat(path string) os.FileInfo {
	info, _ := os.Stat(path)
	return info
}

// settled reports whether any later change of the file (nil: none) shows in
// its modification time.
func settled(info os.FileInfo) bool {
	return info == nil || time.Since(info.ModTime()) > racy
}

func sameFile(a, b os.FileInfo) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return os.SameFile(a, b) && a.Size() == b.Size() && a.ModTime().Equal(b.ModTime())
}

// remembered returns the snapshot while the state file and the key file are
// the ones it was made from, by device, inode, size and modification time.
// The caller holds the file lock.
func (s *Store) remembered() *snapshot {
	s.mu.Lock()
	snap := s.snap
	s.mu.Unlock()
	if snap == nil || sameFile(snap.file, stat(s.path)) && sameFile(snap.key, stat(s.keyPath())) {
		return snap
	}
	s.remember(nil)
	return nil
}

// remember replaces the snapshot; nil forgets it.
func (s *Store) remember(snap *snapshot) {
	s.mu.Lock()
	s.snap = snap
	s.mu.Unlock()
}

// sessionsSlot is the empty sessions object of an encoded Config: only a
// top-level key starts a line two spaces in.
var sessionsSlot = []byte("\n  \"sessions\": {}")

// encode returns cfg as the state file holds it, and the snapshot a load of
// those bytes makes: nil when that load has more to do than decode them (a
// record to drop, a schema to migrate, a key to seal) and so must run.
//
// The session records are encoded one by one and put where the encoding of
// the rest has its empty sessions object, so a record equal to the last
// snapshot's is neither encoded nor decoded again.
func (s *Store) encode(cfg Config) ([]byte, *snapshot, error) {
	s.mu.Lock()
	prev := s.snap
	s.mu.Unlock()
	if prev == nil {
		prev = &snapshot{}
	}
	sessions := cfg.Sessions
	if len(sessions) > 0 {
		cfg.Sessions = map[string]SessionRecord{}
	}
	var rest bytes.Buffer
	enc := json.NewEncoder(&rest)
	enc.SetIndent("", "  ")
	if err := enc.Encode(cfg); err != nil {
		return nil, nil, err
	}
	data := rest.Bytes()
	next := &snapshot{recs: make(map[string][]byte, len(sessions))}
	exact := next.cfg.UnmarshalJSON(data) == nil
	next.cfg.Sessions = make(map[string]SessionRecord, len(sessions))
	encoded := map[string]SessionRecord{} // the records encoded now, as they decode
	keys := slices.Sorted(maps.Keys(sessions))
	size := len(data)
	var rec, old SessionRecord // outside the loop: DeepEqual takes their addresses
	for _, key := range keys {
		rec, old = sessions[key], prev.cfg.Sessions[key]
		text, ok := prev.recs[key]
		if ok && reflect.DeepEqual(&rec, &old) {
			next.cfg.Sessions[key] = old
		} else {
			compact, err := json.Marshal(rec)
			if err != nil {
				return nil, nil, err
			}
			var indented bytes.Buffer
			if err := json.Indent(&indented, compact, "    ", "  "); err != nil {
				return nil, nil, err
			}
			text = indented.Bytes()
			// Decoded from the bytes the file gets: unknown fields keep theirs.
			var back SessionRecord
			exact = exact && back.UnmarshalJSON(text) == nil
			next.cfg.Sessions[key], encoded[key] = back, back
		}
		next.recs[key] = text
		size += len(text) + len(key) + 16 // the key's quotes, escapes and separators
	}
	if len(keys) > 0 {
		at := bytes.Index(data, sessionsSlot) + len(sessionsSlot) - 1
		if at < len(sessionsSlot) {
			return nil, nil, errors.New("store: the encoded state has no sessions object")
		}
		out := append(make([]byte, 0, size), data[:at]...)
		for i, key := range keys {
			name, err := json.Marshal(key)
			if err != nil {
				return nil, nil, err
			}
			if i > 0 {
				out = append(out, ',')
			}
			out = append(append(append(append(out, "\n    "...), name...), ": "...), next.recs[key]...)
		}
		data = append(append(out, "\n  "...), data[at:]...)
	}
	dropped, plainKeys := s.clean(&next.cfg)
	if !exact || len(dropped) > 0 || plainKeys || next.cfg.SchemaVersion != CurrentSchemaVersion {
		return data, nil, nil
	}
	next.cfg = normalize(next.cfg)
	// A record the load changes is not the one its bytes hold: the next save
	// encodes it again, as it does after a load from the file.
	for key, rec := range encoded {
		if got := next.cfg.Sessions[key]; !reflect.DeepEqual(&got, &rec) {
			delete(next.recs, key)
		}
	}
	return data, next, nil
}

// clone returns a copy of v that shares nothing a caller can change with it:
// every pointer, slice and map reachable through exported fields is copied.
// Unexported fields (the unknown-field maps, time.Time) are shared; nothing
// changes them once decoded.
func clone[T any](v T) T {
	deepCopy(reflect.ValueOf(&v).Elem())
	return v
}

// deepCopy replaces what v refers to with a copy of it, in place.
func deepCopy(v reflect.Value) {
	switch v.Kind() {
	case reflect.Pointer:
		if !v.IsNil() {
			p := reflect.New(v.Type().Elem())
			p.Elem().Set(v.Elem())
			deepCopy(p.Elem())
			v.Set(p)
		}
	case reflect.Slice:
		if !v.IsNil() {
			s := reflect.MakeSlice(v.Type(), v.Len(), v.Len())
			reflect.Copy(s, v)
			if hasRefs(v.Type().Elem()) {
				for i := range s.Len() {
					deepCopy(s.Index(i))
				}
			}
			v.Set(s)
		}
	case reflect.Map:
		if !v.IsNil() {
			m := reflect.MakeMapWithSize(v.Type(), v.Len())
			e := reflect.New(v.Type().Elem()).Elem()
			for it := v.MapRange(); it.Next(); {
				e.Set(it.Value())
				deepCopy(e)
				m.SetMapIndex(it.Key(), e)
			}
			v.Set(m)
		}
	case reflect.Struct:
		for _, i := range refFields(v.Type()) {
			deepCopy(v.Field(i))
		}
	}
}

// refFieldsOf caches refFields by struct type.
var refFieldsOf sync.Map

// refFields returns the indexes of the exported fields of struct type t that
// hold a pointer, slice or map, themselves or in a struct.
func refFields(t reflect.Type) []int {
	if fields, ok := refFieldsOf.Load(t); ok {
		return fields.([]int)
	}
	var fields []int
	for i := range t.NumField() {
		if f := t.Field(i); f.IsExported() && hasRefs(f.Type) {
			fields = append(fields, i)
		}
	}
	refFieldsOf.Store(t, fields)
	return fields
}

func hasRefs(t reflect.Type) bool {
	switch t.Kind() {
	case reflect.Pointer, reflect.Slice, reflect.Map:
		return true
	case reflect.Struct:
		return len(refFields(t)) > 0
	}
	return false
}
