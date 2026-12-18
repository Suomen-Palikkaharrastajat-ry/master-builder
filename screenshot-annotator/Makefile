## Palikkashot — cross-browser MV3 extension (Chrome + Firefox)
##
## Usage:
##   make test          — engine, UI and extension end-to-end tests in headless Chromium
##   make lint          — lint the extension with web-ext (Firefox rules)
##   make dist          — build both packages into web-ext-artifacts/
##   make dist-firefox  — .xpi for Firefox (about:debugging → Load Temporary Add-on)
##   make dist-chrome   — .zip for Chrome (or load the folder via chrome://extensions → Load unpacked)
##   make site          — build the website (landing page, downloads, live demo) into _site/
##   make pages         — the deployed site: make site + docs screenshots generated from the demo (Playwright)
##   make site-serve    — preview the built site under the GitHub Pages prefix /master-builder/
##   make site-recipes  — rewrite the committed docs recipes (site/shots/) after a big demo change
##   make shots R=docs/shots  — regenerate screenshots from recipes, headless
##                             (ARGS="--schemes light,dark --langs en,fi" for variants; see README.md)
##   make shots-check R=docs/shots  — report screenshots that drifted from their recipes (ARGS=--update accepts)
##   make clean         — remove build artifacts

SRC_DIR   := $(dir $(realpath $(lastword $(MAKEFILE_LIST))))
ARTIFACTS := $(SRC_DIR)web-ext-artifacts
VERSION   := $(shell sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' $(SRC_DIR)manifest.json | head -1)

# Tools come from nixpkgs on demand; nothing is installed globally.
WEB_EXT   ?= nix run nixpkgs\#web-ext --
# Python 3 with the playwright package and PLAYWRIGHT_BROWSERS_PATH set. `playwright-python` is a
# wrapper that exists on the agent sandbox image only (not in devenv.nix); elsewhere override it, e.g.
# PYTHON="nix shell … --command python3" as shown in README.md (Checking screenshots for drift).
PYTHON    ?= playwright-python
REPORT    ?= shots-report
SITE      ?= $(SRC_DIR)_site
SHOTS     ?= $(SRC_DIR)_shots
PORT      ?= 8000

# Everything the extension needs at runtime (tests, runner and build files stay out of the packages).
PACKAGE   := manifest.json background.js platform.js editor.html engine ui icons

.PHONY: help test lint dist dist-firefox dist-chrome site site-shots pages site-recipes site-serve shots shots-check clean

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | \
		awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-13s\033[0m %s\n", $$1, $$2}'

test: ## Run all tests in headless Chromium (playwright-python)
	cd "$(SRC_DIR)tests" && $(PYTHON) -m unittest discover -s . -v

lint: ## Lint extension sources with web-ext
	$(WEB_EXT) lint --source-dir "$(SRC_DIR)" \
		--ignore-files Makefile README.md 'tests/**' 'runner/**' 'site/**' '_site/**' 'web-ext-artifacts/**' \
		'shots-report/**' '_shots/**' 'icons/brick.svg'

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

site: dist ## Build the website into _site/ (no browser needed)
	python3 "$(SRC_DIR)site/build.py" --out "$(SITE)" --artifacts "$(ARTIFACTS)"

site-shots: site ## Generate the docs screenshots from the built demo into _shots/ (Playwright)
	$(PYTHON) "$(SRC_DIR)site/tools/shots.py" --site "$(SITE)" --out "$(SHOTS)"

pages: site-shots ## Build the deployed site: site + docs screenshots
	python3 "$(SRC_DIR)site/build.py" --out "$(SITE)" --artifacts "$(ARTIFACTS)" --shots "$(SHOTS)"

site-recipes: site ## Rewrite the committed docs recipes in site/shots/ from site/tools/author_recipes.py
	$(PYTHON) "$(SRC_DIR)site/tools/author_recipes.py" --site "$(SITE)"

site-serve: ## Preview the built site (make site or make pages) at http://127.0.0.1:$(PORT)/master-builder/
	@test -f "$(SITE)/index.html" || { echo "No site in $(SITE): run make site or make pages first"; exit 1; }
	@tmp=$$(mktemp -d) && ln -s "$(abspath $(SITE))" "$$tmp/master-builder" && \
		echo "Serving http://127.0.0.1:$(PORT)/master-builder/" && \
		python3 -m http.server --bind 127.0.0.1 --directory "$$tmp" $(PORT)

shots: ## Regenerate screenshots from recipes: make shots R=path/to/recipes [ARGS=--base-url ...]
	$(PYTHON) "$(SRC_DIR)runner/palikkashot_run.py" $(R) $(ARGS)

shots-check: ## Check screenshots for drift: make shots-check R=path/to/recipes [REPORT=shots-report] [ARGS=--update]
	$(PYTHON) "$(SRC_DIR)runner/palikkashot_run.py" $(R) --compare --report-dir "$(REPORT)" $(ARGS)

clean: ## Remove build artifacts
	rm -rf "$(ARTIFACTS)" "$(SITE)" "$(SHOTS)" "$(SRC_DIR)tests/__pycache__" "$(SRC_DIR)runner/__pycache__"
