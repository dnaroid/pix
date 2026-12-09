---
kind: spec
status: active
---

# Audio Analyze

The `audio-analyze` suite module is enabled by default. Its tool
`audio_analyze` uses SDK deferred exposure: the generic `tool_search` is
available but the audio schema is not declared to the parent model until
discovery. This does not enable deferred exposure of web/session tools.
Restricted subagents can explicitly select `audio_analyze` in their tools
list; no search tool is injected into those children. Disable the parent
module with `"modules": {"audio-analyze": false}` and reload the extensions.

## Operations

| Operation | Inputs and output |
| --- | --- |
| status | Reports availability of FFmpeg and FFprobe, dependency installation hint, configured model and upload policy; never installs or uploads. |
| inspect | Project-local path; up to 120 seconds. Optional startSeconds, durationSeconds, zero-based audioTrack. PCM sample peak and RMS dBFS, full-scale sample fraction, DC offset, silence fraction and stereo correlation; waveform and log-frequency spectrogram PNG. |
| semantic | Same file input, at most 30 seconds; optional expected description. Adds actual audio-input model analysis of sound sources, timbre, timing, uncertainty and audible defects. |
| transcribe | Same range limits as semantic; optional language hint; model transcript in the source language, without guaranteed word-level timestamps. The uploaded copy is padded with 0.5 s of leading and 1.5 s of trailing digital silence; original PCM samples and local metrics are unchanged. |
| microphone | macOS interactive parent only; 1–30 seconds of default input; always needs confirmation, then cloud transcription. Not system audio or continuous capture. |

Files must be nonempty regular files inside the project, max 64 MiB.
Ambiguous multi-track files require selection. Local decoding is capped at
48 kHz/two channels. Metrics are not LUFS or true peak; a full-scale sample
does not by itself establish source clipping. Vision models receive a PNG;
text-only models receive metrics and its project-relative path.
Temporary audio is deleted on success/error/abort; only the visualization
is retained on success under `.pi/artifacts/audio-analyze-*/`.
A forced process kill may leave temporary files; there is no stale-file sweep.

## Dependencies and escalation

Every processing request checks both executable versions. If missing,
an interactive macOS parent with Homebrew can confirm the fixed command
`brew install ffmpeg`; the tool then checks both binaries again before
processing. No sudo, arbitrary install scripts or automatic privilege
escalation. On decline, missing Homebrew, failure, unsupported platform
or a headless/restricted child, the error is `NEEDS_USER` with a concrete
installation hint. Do not retry until the dependency is resolved. Linux
and Windows installations remain user-owned. Status only probes.

## Model and privacy

Default OpenRouter model: `google/gemini-2.5-flash-lite`.
Select the model in Desktop **Model Wizard → Agents → Audio → Audio analysis**
or CLI `pix install --models` (customize individual models → Audio).
Both wizards store an optional `audioAnalyzeModel` ref such as
`"openrouter/google/gemini-3.1-flash-lite"` in the user-global
`~/.config/pi/pi-tools-suite.jsonc`. Project config is not consulted.
The explicit wizard selection takes precedence over the legacy
`PIX_AUDIO_ANALYZE_MODEL` environment fallback; if neither is set, Flash
Lite is used. Clearing the slot removes the explicit setting. Each
invocation reads the current selection, snapshots it for the consent and
provider request, and strips the outer `openrouter/` provider prefix.
Changing the model does not authorize audio upload or enable fallbacks.

The wizard intersects its authenticated model inventory with OpenRouter's
public audio-input/text-output catalog (bounded request on opening setup;
no credentials or media sent). The pinned SDK only describes text/image
input, so it cannot supply audio capability by itself. Automatic OpenRouter
routing and batch aliases are excluded. In offline mode or on catalog
failure only the known default is marked audio-capable; existing
configured values remain visible. A catalog capability is not a guarantee
of provider availability or recognition quality.
Use the existing OpenRouter API key or Pi auth.json credentials. File
uploads require interactive consent or a user environment grant
`PIX_AUDIO_ANALYZE_ALLOW_UPLOAD=1`; microphone capture always requires
interactive approval. Offline mode blocks cloud operations. The tool
sends the selected decoded WAV excerpt, not a filename/URL; provider
fallback and data collection are disallowed in the request. Provider
restrictions may cause an error rather than a fallback. Charges can apply.
The description/transcript and image can become part of the parent model
context. Audio-model judgments are hypotheses, not proven facts. The semantic prompt includes measured duration and silence fraction to help the model check its timeline and treats the requested sound as a hypothesis. This does not guarantee source identification or precise timing. Diagnostics omit raw audio, prompts, keys and provider bodies.

Example:

```json
{"operation":"semantic","path":"assets/audio/roller_crash.wav","expected":"A funny roller skate crash against a wall"}
```

The previous [Vosk listener](../assistants/local-vosk-listener.md) is retired;
no runtime Vosk dependency or installer remains. Historical native feasibility
probes and cached user data are retained, not used by this tool.

## Verification

Focused tests: 11/11, including real FFmpeg decoding and PNG generation,
mocked cloud payload/response, cancellation and dependency escalation.
SDK registration/configuration/coverage regression: 31/31; verifies deferred
tool is absent initially and callable after discovery. Strict suite
TypeScript check passes. The later padding and measured-context regression
passed 19/19 (audio and SDK search tests), with strict typecheck and live
extension synchronization passing.

### Live OpenRouter verification (2026-12-09)

Loaded the installed suite with the actual SDK: zero loader errors,
`audio_analyze` registered as deferred, no legacy `listener` tool. FFmpeg and
FFprobe 8.0 available. Upload permission was scoped to the test process
and test recordings (synthetic sounds and speech plus the CC0 metal scrape
recording already used in game-multiplayer); no microphone, personal
recordings or credentials were printed or uploaded as audio.

- Initial run: status and inspect passed, cloud semantic and transcription
  returned actual `google/gemini-2.5-flash-lite` responses. Speech omitted
  its final word and substituted "places" for "plays"; the three-second
  tone/silence/sweep fixture was inaccurately described as a continuous siren.
- Adding 0.5 seconds leading and 1.5 seconds trailing silence in an
  experiment recovered the full speech transcript. Metal scrape was
  incorrectly classified as a startled vocalization.
- Final run after implementing speech padding and objective metric context:
  all five tool executions succeeded. English speech was transcribed
  verbatim ("The purple elephant plays three silver bells."). Original
  metrics remained unchanged. The model still mischaracterized the
  synthetic tones/timing and classified the metal scrape as impacts rather
  than scraping. **Transport passes; general non-speech recognition quality
  does not pass these fixtures.** Keep descriptions as advisory hypotheses.
  No model substitution or automatic provider fallback was enabled.
  Cloud tool end-to-end times in final run: 6.310 s for tones, 1.703 s for
  speech, 2.284 s for metal. Actual cost was not measured.

Evidence: `.pi/artifacts/audio-live-JESQMk/live.log`,
`.pi/artifacts/audio-live-followup-wdgLSi/live.log`,
`.pi/artifacts/audio-live-final-ZScOHv/live.log` and per-case JSON/PNG
in those scratch directories; regression `.pi/artifacts/audio-live-fix-69BAFd/`.
Real microphone recording and an actual package installation were not
performed; dependency checks and simulated installation/decline tests
remain the verified installation evidence.


## Code / ChatGPT MCP

The standalone [headless API](headless-tool-api.md) exports the same executor
in writable mode. The MCP client discovers the audio tool through its tools
inventory; it does not depend on the interactive Pi tool-search lifecycle.
Local inspection is available without a provider grant; cloud file analysis
and transcription require the user-owned environment grant. Microphone and
interactive Homebrew installation are unavailable in this host. FFmpeg
failure returns the existing NEEDS_USER blocker. No audio code is copied
into local-gpt-agent. See that project's docs/pix-headless.md for the
MCP bridge verification and activation lifecycle.
