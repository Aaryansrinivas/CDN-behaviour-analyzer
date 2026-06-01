# CDNProbe+ — Makefile
# Usage: make <target>

.PHONY: install dev build clean

# ── Local development ─────────────────────────────────────────
install:
	pip install -r requirements.txt
	cd frontend && npm install

dev-backend:
	PORT=3000 python app.py

dev-frontend:
	cd frontend && npm start

# Run both concurrently (requires `npm install -g concurrently`)
dev:
	concurrently "make dev-backend" "make dev-frontend"

# ── Production build ──────────────────────────────────────────
# Builds React bundle into frontend/build, then Flask serves it
build:
	cd frontend && npm install && npm run build
	@echo "React build complete → frontend/build/"
	@echo "Start server:  gunicorn app:app"

# ── Cleanup ───────────────────────────────────────────────────
clean:
	rm -rf frontend/build
	find . -type d -name __pycache__ -exec rm -rf {} +
