import { useCallback, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { Linking, Platform, StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';

import { APP_ORIGIN, APP_VERSION } from '@/lib/config';

import { commandScript, useMapBridge } from './bridge';
import { decideNavigation } from './navigation-policy';
import type { MapCommand, PlacesMapHandle, PlacesMapProps } from './types';

/**
 * The address the map page pretends to be loaded from.
 *
 * A WebView showing an HTML string has no address, so its tile requests carry no Referer —
 * and tile servers (OpenStreetMap's since 2025) refuse such requests. Giving the page the
 * app's own public https address makes it identify itself honestly, as their usage policies
 * ask. Until the builder sets EXPO_PUBLIC_APP_ORIGIN the page is served as "localhost",
 * which is enough to develop with but must not be shipped to the stores.
 */
const BASE_URL = `${APP_ORIGIN || 'https://localhost'}/`;

type Props = PlacesMapProps & { ref?: Ref<PlacesMapHandle> };

/**
 * react-native-webview declares its component as `Component<WebViewProps & P>` with `P`
 * defaulting to `undefined`, which TypeScript 6 collapses to `never`. Naming `P` explicitly
 * restores the real props.
 */
type NoExtraProps = Record<never, never>;

/**
 * The Leaflet engine on iOS and Android: the map page inside a WebView. It is the map on
 * Android, and on iPhone whenever Apple's map is not used (`PlacesMap.ios.tsx`). The web
 * version is `PlacesMap.web.tsx`. `bottomInset` is not used yet.
 */
export function LeafletMap({ ref, style, testID, ...props }: Props) {
  const webview = useRef<WebView<NoExtraProps>>(null);
  /** Changing the key creates a brand-new WebView: the only reliable way to restart the page. */
  const [generation, setGeneration] = useState(0);
  const firstLoadPending = useRef(true);

  const send = useCallback((command: MapCommand) => {
    webview.current?.injectJavaScript(commandScript(command));
  }, []);

  const { html, handleMessage, markReloading, handle } = useMapBridge(props, send);
  useImperativeHandle(ref, handle, [handle]);

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => handleMessage(event.nativeEvent.data),
    [handleMessage],
  );

  /** The page itself may load; anything else (attribution links) opens in the browser. */
  const onShouldStartLoad = useCallback((request: ShouldStartLoadRequest) => {
    const decision = decideNavigation(request, {
      baseUrl: BASE_URL,
      firstLoadPending: firstLoadPending.current,
      platform: Platform.OS,
    });
    firstLoadPending.current = false;
    if (decision === 'external') void Linking.openURL(request.url).catch(() => undefined);
    return decision === 'allow';
  }, []);

  /**
   * The system may kill a WebView's process to free memory (typically while the user is in
   * another app, such as the maps app opened for directions). `reload()` cannot bring back a
   * page that was given as a string, so the WebView is replaced; the bridge then replays the
   * markers and returns the map to where it was.
   */
  const recover = useCallback(() => {
    markReloading();
    firstLoadPending.current = true;
    setGeneration((current) => current + 1);
  }, [markReloading]);

  return (
    <View
      style={[
        styles.container,
        { backgroundColor: props.colors.background },
        props.interactive === false && styles.inert,
        style,
      ]}
      testID={testID}>
      <WebView<NoExtraProps>
        key={generation}
        ref={webview}
        source={{ html, baseUrl: BASE_URL }}
        originWhitelist={['*']}
        onMessage={onMessage}
        onShouldStartLoadWithRequest={onShouldStartLoad}
        onContentProcessDidTerminate={recover}
        onRenderProcessGone={recover}
        applicationNameForUserAgent={`OuPrier/${APP_VERSION}`}
        javaScriptEnabled
        domStorageEnabled={false}
        setSupportMultipleWindows={false}
        scrollEnabled={false}
        bounces={false}
        overScrollMode="never"
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        textZoom={100}
        allowsLinkPreview={false}
        dataDetectorTypes="none"
        textInteractionEnabled={false}
        webviewDebuggingEnabled={__DEV__}
        style={[styles.webview, { backgroundColor: props.colors.background }]}
        accessibilityLabel={props.pickMode ? undefined : 'Carte'}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    overflow: 'hidden',
  },
  /** A preview map lets touches through to whatever is underneath (the scrolling page). */
  inert: {
    pointerEvents: 'none',
  },
  webview: {
    flex: 1,
  },
});
