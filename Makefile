BINARY := uam
MODULE := github.com/RandomCodeSpace/unified-agent-manager
CMD := ./cmd/uam
GOBIN ?= $(shell go env GOPATH)/bin
# Release tags sit on generated children of main (docs/contributing/releasing.md); the
# script names the newest release whose source is in this checkout.
VERSION ?= $(shell scripts/version 2>/dev/null || echo dev)
LDFLAGS := -X $(MODULE)/internal/version.Override=$(VERSION)

.PHONY: all build install source-bundle run dev test test-race test-e2e test-aimock test-ui cover cover-web fmt lint check-docs cpd tidy clean web check-web

all: build

build: web source-bundle
	CGO_ENABLED=0 go build -tags copilot_no_inprocess -trimpath -ldflags "-s -w $(LDFLAGS)" -o bin/$(BINARY) $(CMD)

install: web source-bundle
	mkdir -p $(GOBIN)
	CGO_ENABLED=0 go build -tags copilot_no_inprocess -trimpath -ldflags "-s -w $(LDFLAGS)" -o $(GOBIN)/$(BINARY) $(CMD)

# uam source writes out this archive of the source tree; release tags include it.
source-bundle:
	scripts/source-bundle

# The web interface is a Vite build embedded into the binary from
# internal/web/dist. Source builds need Node.js; release tags include the bundle.
# pnpm runs in web/, not with --dir: Corepack takes the pinned version from the
# package.json of the current folder.
web/node_modules/.modules.yaml: web/pnpm-lock.yaml web/package.json web/packages/ui/package.json web/pnpm-workspace.yaml
	cd web && pnpm install --frozen-lockfile
	@touch $@

web: web/node_modules/.modules.yaml
	cd web && pnpm run build
	$(MAKE) check-web

# Tagged bundles must match the regenerated tree exactly, including extra files.
# Source checkouts intentionally leave the generated directory ignored.
check-web:
	@test -s internal/web/dist/index.html
	@set -eu; if test -n "$$(git ls-tree -r --name-only HEAD -- internal/web/dist)"; then \
		git diff --exit-code HEAD -- internal/web/dist; \
		extra="$$(git ls-files --others --ignored --exclude-standard -- internal/web/dist)"; \
		test -z "$$extra" || { printf 'Unexpected generated web assets:\n%s\n' "$$extra"; exit 1; }; \
	fi

run: build
	./bin/$(BINARY) web

# Vite serves the UI. Rebuild only the private Go service on a Go edit.
dev: web/node_modules/.modules.yaml
	cd web && exec node --experimental-strip-types scripts/dev.ts

test: web
	CGO_ENABLED=0 scripts/go-test-split test

# Same command as the CI test-race job: internal/web split across processes.
test-race: web
	scripts/go-test-split race

# Exercise the authenticated daemon lifecycle with the built binary. Test
# directories and tokens are disposable; no provider model calls are made.
test-e2e: build
	CGO_ENABLED=0 UAM_WEB_TEST_BIN=$(CURDIR)/bin/$(BINARY) go test ./internal/cli/ -run '^TestWebServiceOutlivesLauncherTerminal$$' -count=1 -v

# Run the real Copilot CLI against aimock, a local mock model: no sign-in and
# no AI credits. Needs node, copilot on PATH and pnpm install in web/.
test-aimock:
	CGO_ENABLED=0 UAM_AIMOCK_E2E=1 go test ./internal/adapter/copilot/ -run '^TestAimock' -count=1 -v

# The browser regression pack (web/e2e): Chromium drives bin/uam, the real
# Copilot CLI and aimock. Needs copilot on PATH and Playwright's Chromium
# (pnpm exec playwright install chromium in web/). ARGS goes to Playwright,
# e.g. ARGS='e2e/activity.spec.ts -g Deny'.
test-ui: build
	cd web && UAM_E2E_BIN=$(CURDIR)/bin/$(BINARY) pnpm exec playwright test -c e2e $(ARGS)

# Same command as the CI coverage job.
cover: web
	CGO_ENABLED=0 scripts/go-test-split cover coverage.out >/dev/null
	go tool cover -func=coverage.out | tail -1
	@echo "per-package: go tool cover -func=coverage.out"

# Web unit + DOM merged line coverage with the same 85% floor as CI quality-gate.
cover-web: web/node_modules/.modules.yaml
	mkdir -p web/coverage
	node --experimental-strip-types --test --experimental-test-coverage \
		--test-reporter=lcov --test-reporter-destination=web/coverage/lcov.info \
		web/packages/ui/tests/*.test.ts >/dev/null
	cd web && pnpm run test:dom --coverage
	node --experimental-strip-types web/scripts/coverage-gate.ts --lcov web/coverage/dom/lcov.info --unit-lcov web/coverage/lcov.info

fmt: web/node_modules/.modules.yaml
	gofmt -w .
	cd web && pnpm run fmt
	./scripts/docs index --write

lint: check-docs web/node_modules/.modules.yaml
	golangci-lint run ./...
	cd web && pnpm run fmt:check
	cd web && pnpm run lint

check-docs:
	./scripts/docs check

cpd: web/node_modules/.modules.yaml
	cd web && pnpm exec jscpd --config ../.jscpd.json --fail-on-empty --no-tips ..

tidy:
	go mod tidy

clean:
	rm -rf bin
