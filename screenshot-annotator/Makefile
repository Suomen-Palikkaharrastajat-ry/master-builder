## Palikkashot — cross-browser MV3 extension (Chrome + Firefox)
##
## Usage:
##   make test          — engine, UI and extension end-to-end tests in headless Chromium
##   make lint          — lint the extension with web-ext (Firefox rules)
##   make dist          — build both packages into web-ext-artifacts/
##   make dist-firefox  — .xpi for Firefox (about:debugging → Load Temporary Add-on)
##   make dist-chrome   — .zip for Chrome (or load the folder via chrome://extensions → Load unpacked)
##   make shots R=docs/shots  — regenerate screenshots from recipes, headless
##   make clean         — remove build artifacts

SRC_DIR   := $(dir $(realpath $(lastword $(MAKEFILE_LIST))))
ARTIFACTS := $(SRC_DIR)web-ext-artifacts
VERSION   := $(shell sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' $(SRC_DIR)manifest.json | head -1)

# Tools come from nixpkgs on demand; nothing is installed globally.
WEB_EXT   := nix run nixpkgs\#web-ext --
PYTHON    := playwright-python

# Everything the extension needs at runtime (tests, runner and build files stay out of the packages).
PACKAGE   := manifest.json background.js platform.js engine ui icons

.PHONY: help test lint dist dist-firefox dist-chrome shots clean

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | \
		awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-13s\033[0m %s\n", $$1, $$2}'

test: ## Run all tests in headless Chromium (playwright-python)
	cd "$(SRC_DIR)tests" && $(PYTHON) -m unittest discover -s . -v

lint: ## Lint extension sources with web-ext
	$(WEB_EXT) lint --source-dir "$(SRC_DIR)" \
		--ignore-files Makefile README.md 'tests/**' 'runner/**' 'web-ext-artifacts/**' 'icons/brick.svg'

dist: dist-firefox dist-chrome ## Build Firefox and Chrome packages

dist-firefox: ## Build .xpi for Firefox
	@mkdir -p "$(ARTIFACTS)"
	cd "$(SRC_DIR)" && rm -f "$(ARTIFACTS)/palikkashot-$(VERSION).xpi" && \
		python3 -m zipfile -c "$(ARTIFACTS)/palikkashot-$(VERSION).xpi" $(PACKAGE)
	@echo "Firefox: about:debugging → This Firefox → Load Temporary Add-on → $(ARTIFACTS)/palikkashot-$(VERSION).xpi"

dist-chrome: ## Build .zip for Chrome
	@mkdir -p "$(ARTIFACTS)"
	cd "$(SRC_DIR)" && rm -f "$(ARTIFACTS)/palikkashot-$(VERSION)-chrome.zip" && \
		python3 -m zipfile -c "$(ARTIFACTS)/palikkashot-$(VERSION)-chrome.zip" $(PACKAGE)
	@echo "Chrome: chrome://extensions → Developer mode → Load unpacked → $(SRC_DIR)"

shots: ## Regenerate screenshots from recipes: make shots R=path/to/recipes [ARGS=--base-url ...]
	$(PYTHON) "$(SRC_DIR)runner/palikkashot_run.py" $(R) $(ARGS)

clean: ## Remove build artifacts
	rm -rf "$(ARTIFACTS)" "$(SRC_DIR)tests/__pycache__"
