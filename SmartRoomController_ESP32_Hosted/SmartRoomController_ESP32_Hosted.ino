#include <WiFi.h>
#include <WebServer.h>
#include <Preferences.h>
#include "web_assets.h"   // Generated compressed website embedded in ESP32 flash.

// Before uploading, replace these placeholders with your 2.4 GHz Wi-Fi details.
const char* WIFI_SSID = "GlobeAtHome_211C5_2.4";
const char* WIFI_PASSWORD = "dTfNgC3y";

constexpr uint8_t PIR_PIN = 26;  // HC-SR501 OUT
constexpr uint8_t LDR_PIN = 27;  // LM393 LDR digital DO (HIGH = dark)
constexpr uint8_t LED_PIN = 5;   // Prototype LED + resistor

constexpr uint32_t PIR_WARMUP_MS = 30000UL;
constexpr uint32_t WIFI_RETRY_MS = 10000UL;
constexpr uint32_t DEFAULT_TIMEOUT_SECONDS = 10;
constexpr uint32_t MIN_TIMEOUT_SECONDS = 5;
constexpr uint32_t MAX_TIMEOUT_SECONDS = 600;

WebServer server(80);
Preferences preferences;

uint32_t timeoutSeconds = DEFAULT_TIMEOUT_SECONDS;
uint32_t lastMotionMs = 0;
uint32_t startMs = 0;
uint32_t lastWifiRetryMs = 0;
bool recentMotion = false;
bool lightOn = false;
bool autoMode = true;
bool wasWifiConnected = false;

bool pirReady() {
  return millis() - startMs >= PIR_WARMUP_MS;
}

bool motionDetected() {
  return pirReady() && digitalRead(PIR_PIN) == HIGH;
}

// Digital LM393 output: HIGH means darker than the module's threshold.
bool roomIsDark() {
  return digitalRead(LDR_PIN) == HIGH;
}

void applyLight() {
  digitalWrite(LED_PIN, lightOn ? HIGH : LOW);
}

void updateAutomation() {
  if (!autoMode) return;

  const uint32_t now = millis();
  const bool dark = roomIsDark();
  const bool motion = motionDetected();

  if (!dark) {
    lightOn = false;
    recentMotion = false;
  } else if (motion) {
    recentMotion = true;
    lastMotionMs = now;
    lightOn = true;
  } else if (recentMotion && now - lastMotionMs < timeoutSeconds * 1000UL) {
    lightOn = true;
  } else {
    recentMotion = false;
    lightOn = false;
  }
  applyLight();
}

void corsHeaders() {
  // Kept for backward compatibility with the older PC-hosted dashboard.
  // The new ESP32-hosted dashboard is same-origin and does not need CORS.
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type");
  server.sendHeader("Access-Control-Allow-Private-Network", "true");
  server.sendHeader("Cache-Control", "no-store");
}

String makeStatus() {
  String json;
  json.reserve(190);
  json += "{\"lightOn\":";
  json += lightOn ? "true" : "false";
  json += ",\"mode\":\"";
  json += autoMode ? "auto" : "manual";
  json += "\",\"isDark\":";
  json += roomIsDark() ? "true" : "false";
  json += ",\"motionDetected\":";
  json += motionDetected() ? "true" : "false";
  json += ",\"vacancyTimeoutSeconds\":";
  json += String(timeoutSeconds);
  json += ",\"uptimeSeconds\":";
  json += String(millis() / 1000UL);
  json += "}";
  return json;
}

void sendStatus() {
  corsHeaders();
  server.send(200, "application/json", makeStatus());
}

void sendError(int statusCode, const char* message) {
  corsHeaders();
  server.send(statusCode, "application/json", String("{\"error\":\"") + message + "\"}");
}

void handleOptions() {
  corsHeaders();
  server.send(204, "text/plain", "");
}

void handleCommand() {
  // The website sends POST form fields, e.g. type=setLight&on=true.
  if (!server.hasArg("type")) {
    sendError(400, "Missing command type");
    return;
  }

  const String type = server.arg("type");
  if (type == "setLight") {
    if (!server.hasArg("on") || (server.arg("on") != "true" && server.arg("on") != "false")) {
      sendError(400, "on must be true or false");
      return;
    }
    autoMode = false;  // Manual override stays active until AUTO is selected.
    lightOn = server.arg("on") == "true";
    applyLight();
    Serial.printf("Manual LED: %s\n", lightOn ? "ON" : "OFF");
  } else if (type == "setMode") {
    if (!server.hasArg("mode") || (server.arg("mode") != "auto" && server.arg("mode") != "manual")) {
      sendError(400, "mode must be auto or manual");
      return;
    }
    autoMode = server.arg("mode") == "auto";
    if (autoMode) updateAutomation();
    Serial.printf("Mode: %s\n", autoMode ? "AUTO" : "MANUAL");
  } else if (type == "setTimeout") {
    if (!server.hasArg("seconds")) {
      sendError(400, "Missing timeout seconds");
      return;
    }
    const String raw = server.arg("seconds");
    if (raw.length() == 0 || raw.length() > 3) {
      sendError(400, "Timeout must be 5 to 600 seconds");
      return;
    }
    for (size_t i = 0; i < raw.length(); ++i) {
      if (raw[i] < '0' || raw[i] > '9') {
        sendError(400, "Timeout must be an integer");
        return;
      }
    }
    const uint32_t seconds = raw.toInt();
    if (seconds < MIN_TIMEOUT_SECONDS || seconds > MAX_TIMEOUT_SECONDS) {
      sendError(400, "Timeout must be 5 to 600 seconds");
      return;
    }
    timeoutSeconds = seconds;
    preferences.putUInt("offSeconds", timeoutSeconds);
    if (autoMode) updateAutomation();
    Serial.printf("Auto-off timeout: %lu seconds\n", static_cast<unsigned long>(timeoutSeconds));
  } else {
    sendError(400, "Unknown command type");
    return;
  }
  sendStatus();  // Respond with the *actual* updated device state.
}

void serveGzip(const uint8_t* bytes, size_t length, const char* mimeType) {
  server.sendHeader("Content-Encoding", "gzip");
  server.sendHeader("Cache-Control", "no-cache");
  server.send_P(200, mimeType, reinterpret_cast<PGM_P>(bytes), length);
}

void setup() {
  Serial.begin(115200);
  pinMode(PIR_PIN, INPUT);
  pinMode(LDR_PIN, INPUT_PULLUP);
  pinMode(LED_PIN, OUTPUT);
  applyLight();
  startMs = millis();

  preferences.begin("smartroom", false);
  timeoutSeconds = preferences.getUInt("offSeconds", DEFAULT_TIMEOUT_SECONDS);
  if (timeoutSeconds < MIN_TIMEOUT_SECONDS || timeoutSeconds > MAX_TIMEOUT_SECONDS) {
    timeoutSeconds = DEFAULT_TIMEOUT_SECONDS;
  }

  // Static website: gzip-compressed assets embedded in flash as C++ arrays.
  // The phone and API now use a SINGLE ESP32 address, so no PC is involved.
  server.on("/", HTTP_GET, []() {
    serveGzip(INDEX_HTML_GZ, INDEX_HTML_GZ_LEN, "text/html; charset=utf-8");
  });
  server.on("/index.html", HTTP_GET, []() {
    serveGzip(INDEX_HTML_GZ, INDEX_HTML_GZ_LEN, "text/html; charset=utf-8");
  });
  server.on("/styles.css", HTTP_GET, []() {
    serveGzip(STYLES_CSS_GZ, STYLES_CSS_GZ_LEN, "text/css; charset=utf-8");
  });
  server.on("/app.js", HTTP_GET, []() {
    serveGzip(APP_JS_GZ, APP_JS_GZ_LEN, "application/javascript; charset=utf-8");
  });
  server.on("/favicon.ico", HTTP_GET, []() { server.send(204, "text/plain", ""); });

  // Preserve the working API used by both mobile and desktop dashboards.
  server.on("/api/status", HTTP_GET, sendStatus);
  server.on("/api/status", HTTP_OPTIONS, handleOptions);
  server.on("/api/command", HTTP_POST, handleCommand);
  server.on("/api/command", HTTP_OPTIONS, handleOptions);
  server.onNotFound([]() { sendError(404, "Not found"); });

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  lastWifiRetryMs = millis();
  Serial.println("Smart Room Controller with ESP32-hosted website starting...");
  Serial.println("PIR warmup: approx. 30 seconds.");
  Serial.println("Connecting to Wi-Fi...");
}

void loop() {
  // Sensor automation runs regardless of Wi-Fi connection or browser activity.
  updateAutomation();

  const bool connected = WiFi.status() == WL_CONNECTED;
  if (connected && !wasWifiConnected) {
    server.begin();
    Serial.print("OPEN DASHBOARD: http://");
    Serial.println(WiFi.localIP());
    Serial.print("ESP32 API: http://");
    Serial.print(WiFi.localIP());
    Serial.println("/api/status");
  }
  if (!connected && wasWifiConnected) {
    Serial.println("Wi-Fi disconnected; local AUTO still operates.");
  }
  wasWifiConnected = connected;

  if (connected) {
    server.handleClient();
  } else if (millis() - lastWifiRetryMs >= WIFI_RETRY_MS) {
    lastWifiRetryMs = millis();
    WiFi.reconnect();
  }
  delay(10);
}
