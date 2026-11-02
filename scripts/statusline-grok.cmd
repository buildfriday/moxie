@echo off
rem Grok runs a status-line command containing a path as one executable path, so arguments
rem cannot ride in config.toml. This wrapper carries them.
node "%~dp0statusline.mjs" --runtime grok
