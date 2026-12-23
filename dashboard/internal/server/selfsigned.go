package server

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Phones refuse certificates that are valid for longer than 825 days.
const selfSignedLife = 397 * 24 * time.Hour

// EnsureSelfSignedTLS makes a certificate in <dataDir>/tls when there is none,
// for this computer's names and addresses. An existing certificate, uploaded
// or made here, is kept. It returns the SHA-256 fingerprint of a new one, to
// compare with what the browser shows.
func EnsureSelfSignedTLS(dataDir string, now time.Time) (string, error) {
	for _, name := range []string{"cert.pem", "key.pem"} {
		_, err := os.Stat(filepath.Join(dataDir, tlsFolderName, name))
		if err == nil {
			return "", nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return "", err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 127))
	if err != nil {
		return "", err
	}
	template := x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: "SSDiskDB dashboard"},
		NotBefore:    now.Add(-time.Hour),
		NotAfter:     now.Add(selfSignedLife),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames:     []string{"localhost"},
		IPAddresses:  []net.IP{net.IPv4(127, 0, 0, 1), net.IPv6loopback},

		BasicConstraintsValid: true,
	}
	if host, err := os.Hostname(); err == nil && hostPattern.MatchString(host) && !strings.EqualFold(host, "localhost") {
		template.DNSNames = append(template.DNSNames, strings.ToLower(host))
	}
	if addresses, err := net.InterfaceAddrs(); err == nil {
		for _, address := range addresses {
			if network, ok := address.(*net.IPNet); ok && !network.IP.IsLoopback() && !network.IP.IsLinkLocalUnicast() {
				template.IPAddresses = append(template.IPAddresses, network.IP)
			}
		}
	}
	der, err := x509.CreateCertificate(rand.Reader, &template, &template, &key.PublicKey, key)
	if err != nil {
		return "", err
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return "", err
	}
	if err := saveUploadedTLS(dataDir,
		string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})),
		string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER}))); err != nil {
		return "", err
	}
	sum := sha256.Sum256(der)
	return strings.ReplaceAll(fmt.Sprintf("% X", sum[:]), " ", ":"), nil
}

// OpenWithoutTLS reports whether other computers can reach host, a listen
// address, so that a listener without TLS deserves a warning.
func OpenWithoutTLS(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return false
	}
	ip := net.ParseIP(host)
	return ip == nil || !ip.IsLoopback()
}
