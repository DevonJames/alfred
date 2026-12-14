# Alfred local stack
#
#   make alfred                 # desktop + both voice workers; Settings → Voice picks the model
#   make alfred VOICE=live      # same, kept so older shortcuts still start the GPT-Live worker
#   make alfred VOICE=live2     # desktop only; Speech Engine attaches when that model is selected
#   make alfred IOS=1           # desktop + voice + Expo Dev Client (tunnel)
#
# Ctrl+C stops all child processes.

ROOT := $(abspath $(dir $(lastword $(MAKEFILE_LIST))))
IOS ?= 0
# cascade (default) | live (GPT-Live / Ripple) | live2 (ElevenLabs Speech Engine)
VOICE ?= cascade

VIDEO := $(abspath $(ROOT)/../alfred-video)

.PHONY: alfred alfred-ios alfred-live alfredbot friend-zip friend-broker mac-app help \
	alfred-video-server alfred-video-ui alfred-video-all

help:
	@echo "make alfred              Start pnpm desktop + pnpm voice (cascade)"
	@echo "make alfred VOICE=live   Start desktop + pnpm voice:live (GPT-Live / Ripple)"
	@echo "make alfred VOICE=live2  Desktop + ElevenLabs Speech Engine (needs ELEVENLABS_SPEECH_ENGINE_ID)"
	@echo "make alfred IOS=1        Also start Expo Dev Client with --tunnel"
	@echo "make alfred-live         Alias for make alfred VOICE=live"
	@echo "make alfred-ios          Alias for make alfred IOS=1"
	@echo "make alfredbot           AlfredBot kiosk host (http://127.0.0.1:3200)"
	@echo "make mac-app             Build the menu-bar Alfred.app and Alfred.dmg"
	@echo "make alfred-video-server Start the Alfred Video API (serves the web UI)"
	@echo "make alfred-video-ui    Open the Alfred Video web UI"
	@echo "make alfred-video-all   Start Alfred Video and open the UI"

alfred:
	@cd "$(ROOT)" && \
	trap 'echo ""; echo "Stopping Alfred…"; kill 0' INT TERM EXIT; \
	if [ "$(VOICE)" != "live" ] && [ "$(VOICE)" != "live2" ] && [ "$(uname -s)" = "Darwin" ]; then \
		echo "→ build Apple on-device STT helper"; \
		pnpm --filter @alfred/provider-apple-stt run build:native || \
		  echo "  (Apple STT helper build failed — Deepgram still used if keyed)"; \
	fi; \
	echo "→ desktop (http://127.0.0.1:3000)"; \
	echo "  Voice model: Settings → Voice. Workers stay idle until you talk."; \
	if [ "$(VOICE)" = "live2" ]; then \
		echo "→ speech engine attaches when Realtime ElevenLabs is selected"; \
		pnpm desktop & \
	else \
		echo "→ voice (low-latency) and voice:live (GPT-Live), idle until a session"; \
		pnpm desktop & \
		pnpm voice & \
		LIVEKIT_AGENT_NAME=$${LIVEKIT_AGENT_NAME:-alfred-live} pnpm voice:live & \
	fi; \
	if [ "$(IOS)" = "1" ]; then \
		echo "→ iOS Expo Dev Client (--tunnel)"; \
		( cd "$(ROOT)/apps/iOS-client" && npx expo start --dev-client --tunnel ) & \
	fi; \
	wait

alfred-live:
	@$(MAKE) alfred VOICE=live IOS=$(IOS)

alfred-ios:
	@$(MAKE) alfred IOS=1

alfredbot:
	@cd "$(ROOT)" && pnpm alfredbot

friend-broker:
	@cd "$(ROOT)" && pnpm friend-broker

friend-zip:
	@cd "$(ROOT)" && bash scripts/package-friend-app.sh

mac-app:
	@cd "$(ROOT)" && bash scripts/package-mac-app.sh

alfred-video-server alfred-video-ui alfred-video-all:
	@$(MAKE) -C "$(VIDEO)" $@
