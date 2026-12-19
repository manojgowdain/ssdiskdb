// Test-only HTTPS/h2 reverse proxy, with separate TLS upstreams for REST and gRPC.
package main

import (
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
)

func main() {
	if len(os.Args) != 6 {
		log.Fatal("usage: ingress cert key http-port grpc-port bind-port")
	}
	cert, err := os.ReadFile(os.Args[1])
	if err != nil {
		log.Fatal(err)
	}
	ca := x509.NewCertPool()
	if !ca.AppendCertsFromPEM(cert) {
		log.Fatal("invalid certificate")
	}
	transport := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: ca, MinVersion: tls.VersionTLS12}, ForceAttemptHTTP2: true}
	proxy := func(port string) *httputil.ReverseProxy {
		target, _ := url.Parse("https://127.0.0.1:" + port)
		p := httputil.NewSingleHostReverseProxy(target)
		p.Transport = transport
		p.FlushInterval = -1
		return p
	}
	rest, rpc := proxy(os.Args[3]), proxy(os.Args[4])
	listener, err := net.Listen("tcp", "127.0.0.1:"+os.Args[5])
	if err != nil {
		log.Fatal(err)
	}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.Header.Get("Content-Type"), "application/grpc") {
			rpc.ServeHTTP(w, r)
		} else {
			rest.ServeHTTP(w, r)
		}
	})}
	fmt.Println(listener.Addr())
	log.Fatal(server.ServeTLS(listener, os.Args[1], os.Args[2]))
}
