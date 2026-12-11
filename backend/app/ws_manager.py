import logging
from typing import Any, Literal

from fastapi import WebSocket

from app.schemas import WsEnvelope

logger = logging.getLogger(__name__)


class WebSocketManager:
    def __init__(self):
        self._connections: set[WebSocket] = set()  


    @property
    def active_count(self) -> int:
        return len(self._connections)
    
    async def connect(self, websocket: WebSocket) -> None:
        await websocket.accept()
        self._connections.add(websocket)
        logger.info("WebSocket Connected. \nActive clients: %d", len(self._connections))


    def disconnect(self, websocket: WebSocket) -> None:
        self._connections.discard(websocket)
        logger.info("WebSocket Disconnected. \nActive clients: %d", len(self._connections))

    async def broadcast(self, msg_type: Literal["telemetry", "status", "ack"], data: dict[str, Any]) -> None:
        if not self._connections:
            return
        
        envelope = WsEnvelope(type=msg_type, data=data)
        payload_text = envelope.model_dump_json()

        dead_clients: list[WebSocket] = []
        for ws in list(self._connections):
            try:    
                await ws.send_text(payload_text)
            except Exception as exc:
                logger.warning("Dropping dead WebSocket clients: %s", exc)
                dead_clients.append(ws)

        for ws in dead_clients:
            self._connections.discard(ws)

    

