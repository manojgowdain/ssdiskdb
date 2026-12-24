// Package contexts stores the servers this CLI can work with: a name for a
// connection address (data commands with an API key), or for the ssdiskdb
// command of another machine or container, reached over SSH or docker exec.
package contexts

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	ssdiskdb "github.com/manojgowdain/ssdiskdb-go"
)

// Local is the built-in context: the engine on this computer.
const Local = "local"

// Context is one saved server. Either URL is set, or SSH, Docker or both.
type Context struct {
	URL    string `json:"url,omitempty"`    // ssdiskdb://<api-key>@<host>/<server-id>
	SSH    string `json:"ssh,omitempty"`    // [user@]host, ssh://[user@]host:port, or a Host of ~/.ssh/config
	Docker string `json:"docker,omitempty"` // container name, on the SSH host or this computer
	Sudo   bool   `json:"sudo,omitempty"`   // run through sudo on the SSH host
}

// Store is the contexts file.
type Store struct {
	Current  string             `json:"current,omitempty"`
	Contexts map[string]Context `json:"contexts"`
}

// Names start with a letter or digit, so none can be taken for an option.
var (
	namePattern      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	sshPattern       = regexp.MustCompile(`^(ssh://)?[A-Za-z0-9_][A-Za-z0-9_.@:%+-]*$`)
	containerPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]*$`)
	keyPattern       = regexp.MustCompile(`//[^@/]*@`)
)

// Path is the contexts file: SSDISKDB_CONTEXTS_FILE, else contexts.json in the
// user's configuration folder.
func Path() (string, error) {
	if file := os.Getenv("SSDISKDB_CONTEXTS_FILE"); file != "" {
		return file, nil
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "ssdiskdb", "contexts.json"), nil
}

// Load reads the file; a missing one is an empty store.
func Load() (Store, error) {
	store := Store{Contexts: map[string]Context{}}
	path, err := Path()
	if err != nil {
		// Without a home folder nothing can have been saved.
		return store, nil
	}
	raw, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return store, nil
	}
	if err != nil {
		return store, err
	}
	if err := json.Unmarshal(raw, &store); err != nil {
		return store, fmt.Errorf("%s is not valid: %w", path, err)
	}
	if store.Contexts == nil {
		store.Contexts = map[string]Context{}
	}
	return store, nil
}

// Save writes the file for this user only: addresses hold API keys.
func (s Store) Save() error {
	path, err := Path()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	// CreateTemp makes the file readable by this user only.
	tmp, err := os.CreateTemp(filepath.Dir(path), ".contexts-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	if _, err = tmp.Write(append(raw, '\n')); err == nil {
		err = tmp.Sync()
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

// Get finds a context by name; Local always exists and is the zero Context.
func (s Store) Get(name string) (Context, error) {
	if name == "" || name == Local {
		return Context{}, nil
	}
	c, ok := s.Contexts[name]
	if !ok {
		return c, fmt.Errorf("there is no context %q: see 'ssdiskdb context list'", name)
	}
	return c, c.check()
}

// Names lists the saved contexts in order.
func (s Store) Names() []string {
	names := make([]string, 0, len(s.Contexts))
	for name := range s.Contexts {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

// Add saves a context; the first one becomes the current one.
func (s *Store) Add(name string, c Context) error {
	if name == Local {
		return fmt.Errorf("%q is this computer's own engine; choose another name", Local)
	}
	if !namePattern.MatchString(name) {
		return errors.New("a context name has letters, digits, '.', '_' and '-', and starts with a letter or digit")
	}
	if err := c.check(); err != nil {
		return err
	}
	if len(s.Contexts) == 0 && s.Current == "" {
		s.Current = name
	}
	s.Contexts[name] = c
	return nil
}

// Remove forgets a context.
func (s *Store) Remove(name string) error {
	if _, ok := s.Contexts[name]; !ok {
		return fmt.Errorf("there is no context %q", name)
	}
	delete(s.Contexts, name)
	if s.Current == name {
		s.Current = ""
	}
	return nil
}

// Remote tells whether commands run on another machine or in a container.
func (c Context) Remote() bool { return c.SSH != "" || c.Docker != "" }

func (c Context) check() error {
	switch {
	case c.URL != "" && c.Remote():
		return errors.New("a context has either a connection address, or --ssh and --docker")
	case c.URL != "":
		client, err := ssdiskdb.New(c.URL)
		if err != nil {
			return err
		}
		return client.Close()
	case !c.Remote():
		return errors.New("give a connection address (ssdiskdb://<api-key>@<host>/<server-id>), --ssh <user@host> or --docker <container>")
	case c.SSH != "" && !sshPattern.MatchString(c.SSH):
		return errors.New("--ssh is [user@]host, ssh://[user@]host:port, or a Host of ~/.ssh/config")
	case c.Docker != "" && !containerPattern.MatchString(c.Docker):
		return errors.New("--docker is a container name")
	case c.Sudo && c.SSH == "":
		return errors.New("--sudo needs --ssh")
	}
	return nil
}

// String describes the context without its API key.
func (c Context) String() string {
	if c.URL != "" {
		return keyPattern.ReplaceAllString(c.URL, "//***@")
	}
	var parts []string
	if c.SSH != "" {
		parts = append(parts, "ssh "+c.SSH)
	}
	if c.Sudo {
		parts = append(parts, "sudo")
	}
	if c.Docker != "" {
		parts = append(parts, "docker "+c.Docker)
	}
	if len(parts) == 0 {
		return "the engine on this computer"
	}
	return strings.Join(parts, ", ")
}

// Command is the program and arguments that run ssdiskdb with args there.
func (c Context) Command(args []string) []string {
	command := append([]string{"ssdiskdb"}, args...)
	if c.Docker != "" {
		// Not root: files made in the container must stay the engine's own.
		command = append([]string{"docker", "exec", "-i", "-u", "ssdiskdb", c.Docker}, command...)
	}
	if c.Sudo {
		command = append([]string{"sudo", "-n"}, command...)
	}
	if c.SSH == "" {
		return command
	}
	// sshd hands one string to the user's shell, so every word is quoted.
	quoted := make([]string, len(command))
	for i, word := range command {
		quoted[i] = quote(word)
	}
	return []string{"ssh", "-T", "--", c.SSH, strings.Join(quoted, " ")}
}

var plain = regexp.MustCompile(`^[A-Za-z0-9_./:=@%+,-]+$`)

func quote(word string) string {
	if plain.MatchString(word) {
		return word
	}
	return "'" + strings.ReplaceAll(word, "'", `'\''`) + "'"
}
