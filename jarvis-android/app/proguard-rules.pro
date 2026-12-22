# Keep the JavascriptInterface methods used by the WebView.
-keepclassmembers class com.jarvis.assistant.MainActivity$JarvisBridge {
    @android.webkit.JavascriptInterface <methods>;
}
