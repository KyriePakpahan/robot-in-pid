#pragma once

// Task komunikasi (core 0): Wi-Fi STA, klien MQTT (esp-mqtt), parsing perintah, publikasi
// status/telemetri/ack. Tidak pernah memanggil fungsi kontrol atau motor secara langsung.
void commsBegin();
