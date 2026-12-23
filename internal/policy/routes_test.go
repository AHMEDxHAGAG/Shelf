package policy

import (
	"bufio"
	"os"
	"strings"
	"testing"
)

// @tier durable
func TestOpenAPIRoutePermissions(t *testing.T) {
	file, err := os.Open("../../docs/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	routes := make(map[string]string)
	var path, method string
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		line := scanner.Text()
		if line == "components:" {
			break
		}
		switch {
		case strings.HasPrefix(line, "  /") && strings.HasSuffix(line, ":"):
			path = strings.TrimSuffix(strings.TrimSpace(line), ":")
			method = ""
		case strings.HasPrefix(line, "    ") && !strings.HasPrefix(line, "     ") && strings.HasSuffix(line, ":"):
			method = strings.ToUpper(strings.TrimSuffix(strings.TrimSpace(line), ":"))
		case strings.HasPrefix(line, "      x-shelf-permission: "):
			prefix := "/api/v1"
			if strings.HasPrefix(path, "/auth/") {
				prefix = "/api"
			}
			routes[method+" "+prefix+path] = strings.TrimPrefix(line, "      x-shelf-permission: ")
		}
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	if len(routes) != len(routeRules) {
		t.Errorf("OpenAPI has %d rules, policy has %d", len(routes), len(routeRules))
	}
	for pattern, want := range routes {
		if got := Permission(pattern); got != want {
			t.Errorf("%s policy = %q, want %q", pattern, got, want)
		}
	}
}
