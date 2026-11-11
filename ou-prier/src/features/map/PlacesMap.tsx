import { useCallback, useImperativeHandle, useRef, type Ref } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';

import { APP_ORIGIN, APP_VERSION } from '@/lib/config';

import { commandScript, useMapBridge } from './bridge';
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

const sameAddress = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

type Props = PlacesMapProps & { ref?: Ref<PlacesMapHandle> };

/**
 * react-native-webview declares its component as `Component<WebViewProps & P>` with `P`
 * defaulting to `undefined`, which TypeScript 6 collapses to `never`. Naming `P` explicitly
 * restores the real props.
 */
type NoExtraProps = Record<never, never>;

/** The map on iOS and Android: Leaflet inside a WebView. The web version is `PlacesMap.web.tsx`. */
export function PlacesMap({ ref, style, testID, ...props }: Props) {
  const webview = useRef<WebView<NoExtraProps>>(null);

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
    const { url } = request;
    if (sameAddress(url, BASE_URL) || url.startsWith('about:')) return true;
    if (request.isTopFrame === false) return false;
    if (/^https?:\/\//i.test(url)) void Linking.openURL(url).catch(() => undefined);
    return false;
  }, []);

  /** The system may kill a WebView's process to free memory: reload and replay the state. */
  const recover = useCallback(() => {
    markReloading();
    webview.current?.reload();
  }, [markReloading]);

  return (
    <View
      style={[styles.container, { backgroundColor: props.colors.background }, style]}
      pointerEvents={props.interactive === false ? 'none' : 'auto'}
      testID={testID}>
      <WebView<NoExtraProps>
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
  webview: {
    flex: 1,
  },
});
