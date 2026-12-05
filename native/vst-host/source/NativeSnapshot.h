#pragma once
// Renders a native view (NSView* on macOS) and its subviews into a PNG at `path`.
bool nativeViewSnapshotPng(void* nativeView, const char* path, double scale);
