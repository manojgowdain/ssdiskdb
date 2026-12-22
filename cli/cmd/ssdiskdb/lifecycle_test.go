package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestGetHealth(t *testing.T) {
	for _, c := range []struct {
		code       int
		body, fail string
	}{
		{200, `{"status":"ok","service":"ssdiskdb"}`, ""},
		{200, `{"status":"degraded"}`, "status degraded"},
		{503, `{"status":"error"}`, "HTTP 503"},
		{200, `<!doctype html><html>`, "did not answer as SSDiskDB"},
	} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(c.code)
			_, _ = w.Write([]byte(c.body))
		}))
		_, err := getHealth(server.URL + "/health")
		server.Close()
		if c.fail == "" && err != nil || c.fail != "" && (err == nil || !strings.Contains(err.Error(), c.fail)) {
			t.Errorf("%d %s: %v", c.code, c.body, err)
		}
	}
}

func TestParseStart(t *testing.T) {
	o, err := parseStart([]string{"--path", "d", "--cache=100", "--dashboard-port", "9000", "--no-dashboard", "--read-only"})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(o.Engine, " ") != "--path d --cache=100 --read-only" || o.DashboardPort != 9000 || !o.NoDashboard {
		t.Fatalf("%+v", o)
	}
	if engineFlag(o.Engine, "--cache", "") != "100" || engineFlag(o.Engine, "--path", "") != "d" {
		t.Fatal("engineFlag")
	}
	for _, bad := range [][]string{{"--dashboard-port", "x"}, {"--dashboard-port"}, {"--command"}} {
		if _, err := parseStart(bad); err == nil {
			t.Errorf("%v accepted", bad)
		}
	}
}
