# Intelligence daemon

Runs on the computer that holds the models. Alfred, on your Mac, is the control
plane. This process starts and stops `llama-server`, downloads weights, and
reports CPU, memory, and GPU stats.

The model machine does not need an open inbound port. The daemon discovers
Alfred the same way the iPhone does (LAN, then the `api.alfrd.net` relay) and
holds an outbound session. When the daemon's LAN address does answer, Alfred
uses it directly so tokens are not delayed by the relay.

## Run

Start Alfred desktop first, and open Intelligence. The Workstation section is a block of Terminal commands. Paste that whole block into Terminal on the model machine and press Return.

Those `export` lines last for that Terminal window only. Closing the window drops them. Paste the block again the next time you start the daemon.

`ALFRED_DIRECT_URL` is this Alfred's address, so the daemon can call it on the LAN. The server id and claim secret are the fallback through alfrd.net when that address does not answer.

`INTELLIGENCE_DAEMON_PORT` defaults to `9097`. llama-server itself binds to
`127.0.0.1` only. Alfred talks to this daemon, and the daemon talks to the model.

## Fit estimates

`POST /v1/models/evaluate` estimates weight size and KV cache from the
parameter count in the model name (`7B`, `27B`) and the GPU memory `nvidia-smi`
reports. It does not download or execute a remote catalog.

## Status display

On Linux, a USB HID panel with vendor `0416` and product `5302` can show a
one-line status. Other machines report the display as disconnected.

## Service files

`scripts/launchd/com.alfred.intelligence-daemon.plist` and
`scripts/systemd/alfred-intelligence-daemon.service` are templates. Fill in
the paths and the token before loading them.
