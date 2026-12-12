---
id: architecture/composer-and-media
kind: architecture
summary: Why commands, local files, uploads and rendered content need different trust checks.
status: current
topics: [architecture, slash-commands, attachments, diagrams, sandbox, csp, images]
covers:
  - internal/web/server.go
  - internal/web/attachments.go
  - internal/web/event_images.go
  - internal/web/slash_commands.go
  - internal/web/files.go
  - internal/adapter/copilot/attachments.go
  - web/packages/ui/src/lib/attachments.ts
  - web/packages/ui/src/lib/diagram.ts
---

# Composer, attachments, and media architecture

## Slash commands and file references

The provider can advertise commands the web interface cannot safely
handle. Check support before invocation. Falling back to a plain prompt
would send input the user meant as a control. See [[reference/web-commands]].

A file reference names a file on the service host. Its contents and
location can change after selection. An attachment uploads a separate copy
from the browser.

## Browser attachments

Capabilities vary by model and queued work can outlive the picker that
created it. The service checks uploaded content and the selected model.
Keep attachments associated with the correct Thread and distinguish an
upload from a sent prompt. See [[guide/conversation#Attachments]].

## Diagrams in a sandboxed frame

Mermaid needs style permissions that would weaken the main page. The
isolated renderer has no access to the app's cookies or network. The app
displays the result as an image so generated markup cannot run in the
authenticated page. See [[design/motion-accessibility-csp#CSP constraints]].

## Images from tools

The record of a tool call can outlive its output. Keep the relationship
between image and call clear, including when the image is unavailable.
Fetching an external image can disclose that someone opened a Thread.
See [[guide/conversation#Images in replies]].
