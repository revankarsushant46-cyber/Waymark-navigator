# Optional Waymark isolated native runner (Windows)
This is a separate locally installed Node/Playwright host, not a hosted service or extension web crawler. It uses the already-tested script-disabled/offline ephemeral Chromium parser and bounded manual HTTP gate for **explicitly owned, read-only numeric-loopback fixtures only**. Never use private admin endpoints or real user data, no remote URLs. No listening HTTP server, no arbitrary commands, no cookie/profile import. The extension nativeMessaging permission is optional and requested only when an isolated job is explicitly started.
    
1. Keep this entire repository in a stable folder. Install Node 22+, then from `waymark` run `npm install` and `npx playwright install chromium`. Start the synthetic fixture in a separate terminal: `npm run demo`.
2. Extract the extension ZIP and load its extension folder via Edge's `edge://extensions` or Chrome's `chrome://extensions` Developer mode / Load unpacked. Copy the displayed extension ID (32 letters).
3. In **Windows PowerShell 5.1**, from `waymark`, read and run:
   ```powershell
   .\native\install-windows.ps1 -ExtensionId YOUR_EXTENSION_ID -OwnedOrigin http://127.0.0.1:4180 -Browser Edge
   ```
   This creates a small local launcher and registration in your current user's registry only. No administrator access required. The registration pins exactly your extension ID and the single owned fixture origin. Do not relax it or register unknown services. For another owned fixture, remove your old registration explicitly then rerun with the new origin.
4. Open the fictional local fixture in your usual browser, invoke Waymark, inspect the current tab, then use **Isolated capture** (explicit ownership confirmation + optional permission) / **Verify saved route**. The host opens its own separate Chromium and returns a bounded graph or verified route receipt, not your browser data. Closing/cancelling a job disconnects the native port and terminates its sequence; if an operation hangs the native host has a 45-second deadline and launcher 55-second limit.
5. Uninstall: in the extension, remove optional native permission or uninstall it. Remove just the registered `HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.waymark.navigator` (Chrome equivalent `HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.waymark.navigator`) **after checking its default value points to the Waymark manifest**. Then you may remove the specific `%LOCALAPPDATA%\WaymarkNavigator\NativeHost-0.8` folder. Do not remove unrelated registry keys.
    
Actual native protocol and isolated Chromium run are tested in CI against synthetic fixtures. The Windows registry/toolbar permission and native launcher installation must still be tested manually on your Edge/Chrome installation; no automatic registration is performed here. A failed connection does not grant broader access or fall back to remote navigation.
    
References: [Chrome native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging), [Edge native messaging](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/native-messaging).
