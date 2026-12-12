#pragma once
#include "types.h"

// Jalur data antar-core. Task komunikasi (core 0) mengirim Command dan menerima Ack/Snapshot;
// task kontrol (core 1) sebaliknya. Seluruhnya thread-safe dan tidak pernah memblokir.
void busBegin();

bool busPostCommand(const Command &c);   // false jika antrean penuh (route dibebaskan oleh pemanggil)
bool busNextCommand(Command &c);

bool busPostAck(const Ack &a);
bool busNextAck(Ack &a);

void busPublishSnapshot(const Snapshot &s);
Snapshot busReadSnapshot();

void busSetLinkUp(bool up);              // koneksi broker MQTT
bool busLinkUp();
void busMarkHeartbeat();                 // dipanggil saat robot/heartbeat diterima
uint32_t busLastHeartbeatMs();
