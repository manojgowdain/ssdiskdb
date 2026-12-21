package server

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"database/sql"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/manojgowdain/ssdiskdb/dashboard/internal/engine/pb"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

const (
	connectionMetaKey  = "connection"
	tlsFolderName      = "tls"
	connectionMaxBody  = 64 << 10
	tlsUploadMaxBody   = 160 << 10
	maxCertPemFileSize = 60 << 10
)

var (
	hostPattern      = regexp.MustCompile(`(?i)^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$`)
	schemePattern    = regexp.MustCompile(`(?i)^[a-z][a-z0-9+.-]*://`)
	portSuffix       = regexp.MustCompile(`:\d+$`)
	privKeyHeader    = regexp.MustCompile(`-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----`)
	encryptedKeyMark = "-----BEGIN ENCRYPTED PRIVATE KEY-----"
)

type connectionSettings struct {
	Domain     string `json:"domain,omitempty"`
	HTTPS      string `json:"https"`
	PublicPort int    `json:"publicPort,omitempty"`
	RedisHost  string `json:"redisHost,omitempty"`
	RedisPort  int    `json:"redisPort,omitempty"`
	GRPCHost   string `json:"grpcHost,omitempty"`
}

type certificateSummary struct {
	Subject    string   `json:"subject"`
	Issuer     string   `json:"issuer"`
	Names      []string `json:"names"`
	ValidFrom  string   `json:"validFrom"`
	ValidTo    string   `json:"validTo"`
	Expired    bool     `json:"expired"`
	SelfSigned bool     `json:"selfSigned"`
}

type listenerHTTP struct {
	Port uint32 `json:"port"`
	Host string `json:"host,omitempty"`
	TLS  bool   `json:"tls"`
}

type listenerGRPC struct {
	Port uint32 `json:"port"`
	TLS  bool   `json:"tls"`
}

type listenerResp struct {
	Port     uint32 `json:"port"`
	Host     string `json:"host"`
	TLS      bool   `json:"tls"`
	Password bool   `json:"password"`
}

type listenersDTO struct {
	Dashboard *listenerHTTP `json:"dashboard,omitempty"`
	GRPC      *listenerGRPC `json:"grpc,omitempty"`
	Resp      *listenerResp `json:"resp,omitempty"`
}

type tlsState struct {
	Active        bool                `json:"active"`
	Source        *string             `json:"source"`
	Uploaded      *certificateSummary `json:"uploaded"`
	CoversDomain  *bool               `json:"coversDomain"`
	RestartNeeded bool                `json:"restartNeeded"`
}

type connectionInfo struct {
	Listeners listenersDTO       `json:"listeners"`
	Settings  connectionSettings `json:"settings"`
	CanEdit   bool               `json:"canEdit"`
	TLS       tlsState           `json:"tls"`
	Applied   string             `json:"applied,omitempty"`
}

func (a *authAPI) dataDir() string {
	if a.store == nil || a.store.Path() == "" {
		return ""
	}
	return filepath.Dir(a.store.Path())
}

// LoadDashboardTLS returns a TLS config built from an uploaded certificate in
// <dataDir>/tls when both cert.pem and key.pem exist. If neither is present it
// returns (nil, nil).
func LoadDashboardTLS(dataDir string) (*tls.Config, error) {
	if dataDir == "" {
		return nil, nil
	}
	certPath := filepath.Join(dataDir, tlsFolderName, "cert.pem")
	keyPath := filepath.Join(dataDir, tlsFolderName, "key.pem")
	certPEM, err := os.ReadFile(certPath)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	keyPEM, err := os.ReadFile(keyPath)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	pair, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		return nil, err
	}
	return &tls.Config{
		MinVersion:   tls.VersionTLS12,
		Certificates: []tls.Certificate{pair},
	}, nil
}

func (a *authAPI) connection(w http.ResponseWriter, r *http.Request, id identity) {
	switch r.Method + " " + r.URL.Path {
	case "GET /api/connection":
		info, err := a.describeConnection(r, id)
		if err != nil {
			problem(w, http.StatusBadGateway, "Engine listener information unavailable")
			return
		}
		reply(w, http.StatusOK, info)

	case "PUT /api/connection":
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, connectionMaxBody))
		if err != nil {
			problem(w, http.StatusBadRequest, "Request body is invalid or too large")
			return
		}
		settings, err := validateConnectionSettings(raw)
		if err != nil {
			problem(w, http.StatusBadRequest, err.Error())
			return
		}
		if err := a.writeConnectionSettings(r, settings); err != nil {
			unavailable(w)
			return
		}
		info, err := a.describeConnection(r, id)
		if err != nil {
			problem(w, http.StatusBadGateway, "Engine listener information unavailable")
			return
		}
		reply(w, http.StatusOK, info)

	case "POST /api/connection/tls":
		if r.TLS == nil && !isLoopbackAddr(r.RemoteAddr) {
			problem(w, http.StatusBadRequest, "Upload the private key from the server's own machine or over HTTPS: on plain HTTP it would cross the network unencrypted. Or copy the files to the server and start it with --tls-key and --tls-cert.")
			return
		}
		var payload struct {
			Cert string `json:"cert"`
			Key  string `json:"key"`
		}
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, tlsUploadMaxBody))
		if err := decoder.Decode(&payload); err != nil || decoder.Decode(new(any)) != io.EOF {
			problem(w, http.StatusBadRequest, "Send the certificate and key as a JSON object")
			return
		}
		if len(payload.Cert) > maxCertPemFileSize || len(payload.Key) > maxCertPemFileSize {
			problem(w, http.StatusBadRequest, "Certificate or key file is too large for a PEM file")
			return
		}
		if _, err := checkCertificatePair(payload.Cert, payload.Key); err != nil {
			problem(w, http.StatusBadRequest, err.Error())
			return
		}
		if _, err := a.engine.SetTlsCertificate(r.Context(), &pb.TlsCertificate{
			CertPem: payload.Cert,
			KeyPem:  payload.Key,
		}); err != nil {
			if st, ok := status.FromError(err); ok && st.Code() == codes.InvalidArgument {
				problem(w, http.StatusBadRequest, st.Message())
				return
			}
			problem(w, http.StatusBadGateway, "Could not save TLS certificate on the engine")
			return
		}
		if err := saveUploadedTLS(a.dataDir(), payload.Cert, payload.Key); err != nil {
			problem(w, http.StatusInternalServerError, "Could not save TLS certificate for the dashboard")
			return
		}
		info, err := a.describeConnection(r, id)
		if err != nil {
			problem(w, http.StatusBadGateway, "Engine listener information unavailable")
			return
		}
		info.Applied = "restart"
		reply(w, http.StatusOK, info)

	case "DELETE /api/connection/tls":
		if _, err := a.engine.ClearTlsCertificate(r.Context(), &pb.Empty{}); err != nil {
			problem(w, http.StatusBadGateway, "Could not remove TLS certificate from the engine")
			return
		}
		if err := removeUploadedTLS(a.dataDir()); err != nil {
			problem(w, http.StatusInternalServerError, "Could not remove dashboard TLS certificate")
			return
		}
		info, err := a.describeConnection(r, id)
		if err != nil {
			problem(w, http.StatusBadGateway, "Engine listener information unavailable")
			return
		}
		reply(w, http.StatusOK, info)

	default:
		problem(w, http.StatusMethodNotAllowed, "Method not allowed")
	}
}

func (a *authAPI) describeConnection(r *http.Request, id identity) (connectionInfo, error) {
	raw, err := a.engine.GetListeners(r.Context(), &pb.Empty{})
	if err != nil {
		return connectionInfo{}, err
	}
	var listeners listenersDTO
	engineTLS := false
	if raw.Http != nil {
		listeners.Dashboard = &listenerHTTP{
			Port: raw.Http.Port,
			Host: raw.Http.Host,
			TLS:  raw.Http.Tls,
		}
		engineTLS = raw.Http.Tls
	}
	if raw.Grpc != nil {
		listeners.GRPC = &listenerGRPC{
			Port: raw.Grpc.Port,
			TLS:  raw.Grpc.Tls,
		}
	}
	if raw.Resp != nil {
		listeners.Resp = &listenerResp{
			Port:     raw.Resp.Port,
			Host:     raw.Resp.Host,
			TLS:      raw.Resp.Tls,
			Password: raw.Resp.Password,
		}
	}
	defaultHTTPS := "none"
	if engineTLS {
		defaultHTTPS = "server"
	}
	settings := a.readConnectionSettings(r, defaultHTTPS)
	uploaded := readUploadedCertSummary(a.dataDir(), a.now())
	active := engineTLS || r.TLS != nil
	var source *string
	if active {
		s := "flags"
		if uploaded != nil {
			s = "dashboard"
		}
		source = &s
	}
	var covers *bool
	if uploaded != nil && settings.Domain != "" {
		ok := certificateCovers(uploaded.Names, settings.Domain)
		covers = &ok
	}
	restartNeeded := (uploaded != nil && !active) || (uploaded == nil && source != nil && *source == "dashboard")
	return connectionInfo{
		Listeners: listeners,
		Settings:  settings,
		CanEdit:   id.role == "admin",
		TLS: tlsState{
			Active:        active,
			Source:        source,
			Uploaded:      uploaded,
			CoversDomain:  covers,
			RestartNeeded: restartNeeded,
		},
	}, nil
}

func (a *authAPI) readConnectionSettings(r *http.Request, defaultHTTPS string) connectionSettings {
	fallback := connectionSettings{HTTPS: defaultHTTPS}
	if a.store == nil {
		return fallback
	}
	var raw string
	err := a.store.DB().QueryRowContext(r.Context(), "SELECT value FROM settings WHERE key = ?", connectionMetaKey).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) || err != nil || raw == "" {
		return fallback
	}
	parsed, err := validateConnectionSettings([]byte(raw))
	if err != nil {
		return fallback
	}
	return parsed
}

func (a *authAPI) writeConnectionSettings(r *http.Request, settings connectionSettings) error {
	encoded, err := json.Marshal(settings)
	if err != nil {
		return err
	}
	_, err = a.store.DB().ExecContext(
		r.Context(),
		`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
		 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
		connectionMetaKey,
		string(encoded),
		a.now().UnixMilli(),
	)
	return err
}

func normalizeHost(raw any, field string) (string, error) {
	if raw == nil {
		return "", nil
	}
	s, ok := raw.(string)
	if !ok {
		return "", errors.New(field + " must be a host name")
	}
	host := strings.ToLower(strings.TrimSpace(s))
	if host == "" {
		return "", nil
	}
	if schemePattern.MatchString(host) {
		u, err := url.Parse(host)
		if err != nil {
			return "", errors.New(field + " is not a valid address")
		}
		host = u.Hostname()
	}
	if i := strings.IndexByte(host, '/'); i >= 0 {
		host = host[:i]
	}
	host = portSuffix.ReplaceAllString(host, "")
	host = strings.TrimSuffix(host, ".")
	if host == "" {
		return "", nil
	}
	if len(host) <= 253 && hostPattern.MatchString(host) {
		return host, nil
	}
	trimmed := strings.TrimSuffix(strings.TrimPrefix(host, "["), "]")
	if strings.Contains(trimmed, ":") && net.ParseIP(trimmed) != nil {
		return host, nil
	}
	return "", errors.New(field + " must be a domain such as db.example.com or an IP address")
}

func parseConnectionPort(raw any, field string) (int, error) {
	if raw == nil {
		return 0, nil
	}
	var n float64
	switch v := raw.(type) {
	case string:
		s := strings.TrimSpace(v)
		if s == "" {
			return 0, nil
		}
		parsed, err := strconv.ParseFloat(s, 64)
		if err != nil {
			return 0, errors.New(field + " must be a port from 1 to 65535")
		}
		n = parsed
	case float64:
		n = v
	default:
		return 0, errors.New(field + " must be a port from 1 to 65535")
	}
	if math.IsNaN(n) || math.IsInf(n, 0) || math.Trunc(n) != n || n < 1 || n > 65535 {
		return 0, errors.New(field + " must be a port from 1 to 65535")
	}
	return int(n), nil
}

func validateConnectionSettings(raw []byte) (connectionSettings, error) {
	var input map[string]any
	if err := json.Unmarshal(raw, &input); err != nil || input == nil {
		return connectionSettings{}, errors.New("Send the connection settings as a JSON object")
	}
	httpsMode := "none"
	if v, ok := input["https"]; ok && v != nil {
		s, ok := v.(string)
		if !ok || (s != "server" && s != "proxy" && s != "none") {
			return connectionSettings{}, errors.New(`https must be "server", "proxy" or "none"`)
		}
		httpsMode = s
	}
	domain, err := normalizeHost(input["domain"], "Domain")
	if err != nil {
		return connectionSettings{}, err
	}
	publicPort, err := parseConnectionPort(input["publicPort"], "Public port")
	if err != nil {
		return connectionSettings{}, err
	}
	redisHost, err := normalizeHost(input["redisHost"], "Redis host")
	if err != nil {
		return connectionSettings{}, err
	}
	redisPort, err := parseConnectionPort(input["redisPort"], "Redis port")
	if err != nil {
		return connectionSettings{}, err
	}
	grpcHost, err := normalizeHost(input["grpcHost"], "gRPC host")
	if err != nil {
		return connectionSettings{}, err
	}
	return connectionSettings{
		Domain:     domain,
		HTTPS:      httpsMode,
		PublicPort: publicPort,
		RedisHost:  redisHost,
		RedisPort:  redisPort,
		GRPCHost:   grpcHost,
	}, nil
}

func isLoopbackAddr(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	host = strings.TrimSuffix(strings.TrimPrefix(host, "["), "]")
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func checkCertificatePair(certPEM, keyPEM string) (*x509.Certificate, error) {
	if !strings.Contains(certPEM, "-----BEGIN CERTIFICATE-----") {
		return nil, errors.New("The certificate must be a PEM file that starts with -----BEGIN CERTIFICATE-----")
	}
	if !privKeyHeader.MatchString(keyPEM) {
		return nil, errors.New("The private key must be a PEM file that starts with -----BEGIN PRIVATE KEY-----")
	}
	if strings.Contains(keyPEM, encryptedKeyMark) {
		return nil, errors.New("The private key is protected by a passphrase. Export it without one (openssl pkey -in key.pem -out plain.pem)")
	}
	block, _ := pem.Decode([]byte(certPEM))
	if block == nil || block.Type != "CERTIFICATE" {
		return nil, errors.New("The certificate cannot be read")
	}
	leaf, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return nil, errors.New("The certificate cannot be read: " + err.Error())
	}
	if _, err := tls.X509KeyPair([]byte(certPEM), []byte(keyPEM)); err != nil {
		msg := err.Error()
		if strings.Contains(msg, "does not match") {
			return nil, errors.New("The private key does not belong to this certificate. Upload the key that was created with it")
		}
		return nil, errors.New("The private key cannot be read: " + msg)
	}
	return leaf, nil
}

func summarizeCertificate(cert *x509.Certificate, now time.Time) *certificateSummary {
	names := make([]string, 0, len(cert.DNSNames)+len(cert.IPAddresses))
	names = append(names, cert.DNSNames...)
	for _, ip := range cert.IPAddresses {
		names = append(names, ip.String())
	}
	return &certificateSummary{
		Subject:    cert.Subject.String(),
		Issuer:     cert.Issuer.String(),
		Names:      names,
		ValidFrom:  cert.NotBefore.UTC().Format(time.RFC3339),
		ValidTo:    cert.NotAfter.UTC().Format(time.RFC3339),
		Expired:    cert.NotAfter.Before(now),
		SelfSigned: bytes.Equal(cert.RawSubject, cert.RawIssuer),
	}
}

// certificateCovers reports whether an exact or single-label wildcard DNS name
// (or IP string) matches host.
func certificateCovers(names []string, host string) bool {
	wanted := strings.ToLower(strings.TrimSuffix(strings.TrimPrefix(host, "["), "]"))
	for _, name := range names {
		pattern := strings.ToLower(name)
		if pattern == wanted {
			return true
		}
		if !strings.HasPrefix(pattern, "*.") {
			continue
		}
		rest := pattern[1:]
		if strings.HasSuffix(wanted, rest) && !strings.Contains(wanted[:len(wanted)-len(rest)], ".") {
			return true
		}
	}
	return false
}

func readUploadedCertSummary(dataDir string, now time.Time) *certificateSummary {
	if dataDir == "" {
		return nil
	}
	folder := filepath.Join(dataDir, tlsFolderName)
	certBytes, err := os.ReadFile(filepath.Join(folder, "cert.pem"))
	if err != nil {
		return nil
	}
	if _, err := os.Stat(filepath.Join(folder, "key.pem")); err != nil {
		return nil
	}
	block, _ := pem.Decode(certBytes)
	if block == nil || block.Type != "CERTIFICATE" {
		return nil
	}
	leaf, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return nil
	}
	return summarizeCertificate(leaf, now)
}

func saveUploadedTLS(dataDir, certPEM, keyPEM string) error {
	if dataDir == "" {
		return errors.New("dashboard data directory unavailable")
	}
	folder := filepath.Join(dataDir, tlsFolderName)
	if err := os.MkdirAll(folder, 0o700); err != nil {
		return err
	}
	certTemp := filepath.Join(folder, "cert.pem.tmp")
	keyTemp := filepath.Join(folder, "key.pem.tmp")
	if err := writeFileAtomic(certTemp, []byte(strings.TrimSpace(certPEM)+"\n"), 0o644); err != nil {
		return err
	}
	if err := writeFileAtomic(keyTemp, []byte(strings.TrimSpace(keyPEM)+"\n"), 0o600); err != nil {
		_ = os.Remove(certTemp)
		return err
	}
	// Rename key first, then cert, so a restart never pairs a new cert with an old key.
	if err := os.Rename(keyTemp, filepath.Join(folder, "key.pem")); err != nil {
		_ = os.Remove(certTemp)
		_ = os.Remove(keyTemp)
		return err
	}
	if err := os.Rename(certTemp, filepath.Join(folder, "cert.pem")); err != nil {
		_ = os.Remove(certTemp)
		return err
	}
	return nil
}

func writeFileAtomic(path string, data []byte, mode os.FileMode) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, mode)
	if err != nil {
		return err
	}
	if runtime.GOOS != "windows" {
		_ = f.Chmod(mode)
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		_ = os.Remove(path)
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		_ = os.Remove(path)
		return err
	}
	return f.Close()
}

func removeUploadedTLS(dataDir string) error {
	if dataDir == "" {
		return nil
	}
	folder := filepath.Join(dataDir, tlsFolderName)
	for _, name := range []string{"cert.pem", "key.pem"} {
		err := os.Remove(filepath.Join(folder, name))
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}
