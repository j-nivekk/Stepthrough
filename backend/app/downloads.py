"""A download that breaks off halfway has to look that way. When what is being sent fails (someone deletes a run while
another person downloads the project), the ``@app.middleware("http")`` layers still end the response as if it were
whole, and the browser keeps half a file as a finished download. Here the end is held back instead, so that the
server closes the connection and the browser says that the download failed."""

from __future__ import annotations

from fastapi.responses import StreamingResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

KEY = "stepthrough.broken_off"


class DownloadResponse(StreamingResponse):
    """Sends something as it is made, and leaves word for the layer below when that fails."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        except Exception as error:
            scope.setdefault(KEY, []).append(error)
            raise


class BrokenOffMiddleware:
    """Around all other layers: no proper end for a response that failed on its way."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        failures: list[Exception] = []
        scope[KEY] = failures

        async def send_unless_broken(message: Message) -> None:
            if failures and message["type"] == "http.response.body" and not message.get("more_body", False):
                raise failures[0]
            await send(message)

        await self.app(scope, receive, send_unless_broken)
