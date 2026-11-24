import { useCallback, useEffect, useState } from 'react';

import { MapBridge, type BridgeCallbacks, type BridgeState, type SendCommand } from './bridge-core';
import { buildMapHtml } from './map-html';
import type { PlacesMapHandle, PlacesMapProps } from './types';

export { commandScript, parseMapEvent } from './bridge-core';

/**
 * React glue for the map bridge, shared by the native (WebView) and web (iframe) wrappers:
 * builds the page once, and hands every render's props to a `MapBridge`, which decides what
 * to tell the page. `send` is how the wrapper delivers a command to its page.
 */
export function useMapBridge(props: PlacesMapProps, send: SendCommand) {
  // Built once: later changes travel as commands, so the map never reloads or loses its position.
  const [html] = useState(() =>
    buildMapHtml({
      initialCenter: props.initialCenter,
      initialZoom: props.initialZoom ?? 14,
      tiles: props.tiles,
      colorScheme: props.colorScheme,
      colors: props.colors,
      interactive: props.interactive ?? true,
      pickMode: props.pickMode ?? false,
      lang: props.lang,
    }),
  );

  const state: BridgeState = {
    markers: props.markers,
    selectedId: props.selectedId ?? null,
    userLocation: props.userLocation ?? null,
    pickMode: props.pickMode ?? false,
    interactive: props.interactive ?? true,
    colorScheme: props.colorScheme,
    colors: props.colors,
    // Preview maps and the position picker have nothing over them.
    bottomInset: props.pickMode || props.interactive === false ? 0 : props.bottomInset,
  };
  const callbacks: BridgeCallbacks = {
    onReady: props.onReady,
    onRegionChange: props.onRegionChange,
    onMarkerPress: props.onMarkerPress,
    onMapPress: props.onMapPress,
    onLongPress: props.onLongPress,
    onTileError: props.onTileError,
  };

  const [bridge] = useState(() => new MapBridge(state, send));

  // After every render: the bridge compares with what it last saw and sends only the changes.
  useEffect(() => {
    bridge.sync(state, callbacks, send);
  });

  const handleMessage = useCallback((raw: unknown) => bridge.handleMessage(raw), [bridge]);
  const markReloading = useCallback(() => bridge.markReloading(), [bridge]);
  const handle = useCallback(
    (): PlacesMapHandle => ({
      flyTo: (center, zoom) => bridge.dispatch({ type: 'flyTo', center, zoom }),
      fitBounds: (bounds, paddingPx) => bridge.dispatch({ type: 'fitBounds', bounds, paddingPx }),
    }),
    [bridge],
  );

  return { html, handleMessage, markReloading, handle };
}
