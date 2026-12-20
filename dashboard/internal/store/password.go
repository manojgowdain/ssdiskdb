package store

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"

	"golang.org/x/crypto/scrypt"
)

var usernamePattern = regexp.MustCompile("^[A-Za-z0-9._@-]+$")

func ValidateUsername(name string) error {
	switch {
	case strings.TrimSpace(name) == "":
		return errors.New("Username is required")
	case strings.TrimSpace(name) != name:
		return errors.New("Username must not start or end with spaces")
	case len(utf16.Encode([]rune(name))) > 64:
		return errors.New("Username must be at most 64 characters")
	case !usernamePattern.MatchString(name):
		return errors.New("Username may only contain letters, digits, '.', '_', '@' and '-'")
	}
	return nil
}

func ValidatePassword(password string) error {
	n := len(utf16.Encode([]rune(password)))
	if n < 8 {
		return errors.New("Password must be at least 8 characters")
	}
	if n > 1024 {
		return errors.New("Password must be at most 1024 characters")
	}
	return nil
}

func HashPassword(password string) (string, error) {
	salt := make([]byte, 16)
	rand.Read(salt)
	key, err := scrypt.Key([]byte(password), salt, 16384, 8, 1, 32)
	if err != nil {
		return "", err
	}
	return "scrypt$16384$8$1$" + base64.StdEncoding.EncodeToString(salt) + "$" + base64.StdEncoding.EncodeToString(key), nil
}

func verifyPassword(password, stored string) (matched, upgrade bool) {
	if len(stored) == 64 {
		expected, err := hex.DecodeString(stored)
		if err == nil {
			actual := sha256.Sum256([]byte(password))
			matched = subtle.ConstantTimeCompare(actual[:], expected) == 1
			return matched, matched
		}
	}
	parts := strings.Split(stored, "$")
	if len(parts) != 6 || parts[0] != "scrypt" {
		return false, false
	}
	n, e1 := strconv.Atoi(parts[1])
	r, e2 := strconv.Atoi(parts[2])
	p, e3 := strconv.Atoi(parts[3])
	if e1 != nil || e2 != nil || e3 != nil || r < 1 || r > 32 || p < 1 || p > 16 || n < 2 || n&(n-1) != 0 || n > (64<<20)/(128*r) {
		return false, false
	}
	salt, e1 := base64.StdEncoding.DecodeString(parts[4])
	expected, e2 := base64.StdEncoding.DecodeString(parts[5])
	if e1 != nil || e2 != nil || len(salt) < 8 || len(expected) < 16 || len(expected) > 128 {
		return false, false
	}
	actual, err := scrypt.Key([]byte(password), salt, n, r, p, len(expected))
	matched = err == nil && subtle.ConstantTimeCompare(actual, expected) == 1
	return matched, matched && (n != 16384 || r != 8 || p != 1)
}

// Authenticate returns an empty role for invalid credentials.
func (s *Store) Authenticate(ctx context.Context, name, password string) (string, error) {
	var stored, role string
	err := s.db.QueryRowContext(ctx, "SELECT password_hash, 'admin' FROM admin_account WHERE username=? UNION ALL SELECT password_hash, role FROM subaccounts WHERE username=? LIMIT 1", name, name).Scan(&stored, &role)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	ok, upgrade := verifyPassword(password, stored)
	if !ok {
		return "", nil
	}
	if upgrade {
		hash, err := HashPassword(password)
		if err != nil {
			return "", err
		}
		stmt := "UPDATE subaccounts SET password_hash=? WHERE username=? AND password_hash=? AND role=?"
		args := []any{hash, name, stored, role}
		if role == "admin" {
			stmt = "UPDATE admin_account SET password_hash=? WHERE username=? AND password_hash=?"
			args = args[:3]
		}
		result, err := s.db.ExecContext(ctx, stmt, args...)
		if err != nil {
			return "", err
		}
		changed, err := result.RowsAffected()
		if err != nil || changed != 1 {
			return "", err
		}
	}
	return role, nil
}
