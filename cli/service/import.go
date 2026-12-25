package service

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
)

// importData copies the data folder of an earlier SSDiskDB (0.5 keeps the same format)
// to the service's own folder, before its first start. The original is only read. A
// service that already has data keeps it. own hands every copied file and folder to the
// service's account; it may be nil.
func importData(out io.Writer, from, to string, own func(path string) error) error {
	if from == "" {
		return nil
	}
	from, err := filepath.Abs(from)
	if err != nil {
		return err
	}
	source, err := os.Stat(from)
	if err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(from, "CURRENT")); err != nil {
		return fmt.Errorf("%s holds no SSDiskDB data: %w", from, err)
	}
	if target, err := os.Stat(to); err == nil {
		if os.SameFile(source, target) {
			return nil
		}
		entries, err := os.ReadDir(to)
		if err != nil {
			return err
		}
		if len(entries) > 0 {
			_, err := fmt.Fprintf(out, "Kept the data already in %s; %s was not copied.\n", to, from)
			return err
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	// Copied next to it and renamed, so an interrupted copy is never used.
	tmp, err := os.MkdirTemp(filepath.Dir(to), ".importing-")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(tmp) }()
	err = filepath.WalkDir(from, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(from, path)
		if err != nil {
			return err
		}
		dest := filepath.Join(tmp, rel)
		switch {
		case rel == "LOCK": // LevelDB makes its own
			return nil
		case entry.IsDir():
			if err := os.MkdirAll(dest, 0700); err != nil {
				return err
			}
		case entry.Type().IsRegular():
			if err := copyFile(path, dest); err != nil {
				return err
			}
		default:
			return fmt.Errorf("%s is not a regular file or folder", path)
		}
		if own != nil {
			return own(dest)
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("copy %s: %w", from, err)
	}
	if err := os.Remove(to); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if err := os.Rename(tmp, to); err != nil {
		return err
	}
	_, err = fmt.Fprintf(out, "Copied the data of %s to %s\n", from, to)
	return err
}

func copyFile(from, to string) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	file, err := os.OpenFile(to, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = io.Copy(file, in)
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	return err
}
