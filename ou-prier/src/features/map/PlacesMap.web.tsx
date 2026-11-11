import {
  createElement,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  type Ref,
} from 'react';
import { StyleSheet, View } from 'react-native';

import { useMapBridge } from './bridge';
import { MAP_CHANNEL } from './page-script';
import type { MapCommand, PlacesMapHandle, PlacesMapProps } from './types';

type Props = PlacesMapProps & { ref?: Ref<PlacesMapHandle> };

/**
 * The map in a browser: the same Leaflet page as on native, inside an iframe.
 *
 * The iframe keeps `allow-same-origin` on purpose. A fully isolated frame has an opaque
 * origin, and browsers then send NO Referer with its image requests — which tile servers
 * (OpenStreetMap's among them) refuse. Sharing the site's origin makes tile requests carry
 * this site's address, as the tile usage policies require.
 *
 * What protects the app instead: the page has a strict Content-Security-Policy (no external
 * script, no fetch, images from the tile server only), place names never reach its DOM as
 * HTML, and every message crossing the bridge is validated on both sides.
 */
export function PlacesMap({ ref, style, testID, ...props }: Props) {
  const frame = useRef<HTMLIFrameElement | null>(null);

  const send = useCallback((command: MapCommand) => {
    // The page is a srcdoc document of this site: same origin, so the message cannot be
    // delivered to anything else. The page only accepts messages coming from its parent.
    frame.current?.contentWindow?.postMessage(
      { channel: MAP_CHANNEL, command },
      window.location.origin,
    );
  }, []);

  const { html, handleMessage, handle } = useMapBridge(props, send);
  useImperativeHandle(ref, handle, [handle]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      // Only this map's own iframe may talk to this component.
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const data: unknown = event.data;
      if (typeof data !== 'object' || data === null) return;
      const { channel, event: payload } = data as { channel?: unknown; event?: unknown };
      if (channel === MAP_CHANNEL) handleMessage(payload);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [handleMessage]);

  return (
    <View
      style={[
        styles.container,
        { backgroundColor: props.colors.background },
        props.interactive === false && styles.inert,
        style,
      ]}
      testID={testID}>
      {createElement('iframe', {
        ref: frame,
        srcDoc: html,
        title: 'Carte',
        sandbox: 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox',
        referrerPolicy: 'strict-origin-when-cross-origin',
        style: { border: 0, width: '100%', height: '100%', display: 'block' },
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    overflow: 'hidden',
  },
  /** A preview map lets clicks through to whatever is underneath (the scrolling page). */
  inert: {
    pointerEvents: 'none',
  },
});
