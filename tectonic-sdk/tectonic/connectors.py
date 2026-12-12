"""External data connectors (Meta Ads, Google Analytics 4, HTTP) integration."""

from __future__ import annotations

from typing import Any
from urllib.parse import quote

from ._transport import AsyncTransport, SyncTransport


def _connect_body(connector: str, scheme: str, values: dict[str, Any], connection: str) -> dict[str, Any]:
    return {"connector": connector, "scheme": scheme, "values": values, "connection": connection}


def _fetch_body(connector: str, resource: str, params: dict[str, Any] | None, connection: str) -> dict[str, Any]:
    return {"connector": connector, "resource": resource, "params": params or {}, "connection": connection}


def _action_body(connector: str, action: str, params: dict[str, Any] | None, connection: str) -> dict[str, Any]:
    return {"connector": connector, "action": action, "params": params or {}, "connection": connection}


class ConnectorsResource:
    """Synchronous external data connector management and queries."""

    def __init__(self, transport: SyncTransport) -> None:
        self._t = transport

    def catalog(self) -> list[dict[str, Any]]:
        return list(self._t.json("GET", "/v1/connectors/catalog").get("connectors") or [])

    def connections(self) -> list[dict[str, Any]]:
        return list(self._t.json("GET", "/v1/connectors/connections").get("connections") or [])

    def connect(
        self,
        connector: str,
        *,
        scheme: str,
        values: dict[str, Any],
        connection: str = "default",
    ) -> dict[str, Any]:
        return self._t.json(
            "POST",
            "/v1/connectors/connect",
            json_body=_connect_body(connector, scheme, values, connection),
            retry=False,
        )

    def disconnect(self, connector: str, *, connection: str = "default") -> dict[str, Any]:
        return self._t.json(
            "DELETE",
            f"/v1/connectors/connections/{quote(connector, safe='')}",
            params={"connection": connection},
        )

    def notices(self, *, after: int = 0, project: str | None = None) -> dict[str, Any]:
        params: dict[str, Any] = {"after": after}
        if project:
            params["project"] = project
        return self._t.json("GET", "/v1/connectors/notices", params=params)

    def fetch_data(
        self,
        connector: str,
        resource: str,
        *,
        params: dict[str, Any] | None = None,
        connection: str = "default",
    ) -> dict[str, Any]:
        res = self._t.invoke_module(
            "external_connectors",
            "fetch_data",
            _fetch_body(connector, resource, params, connection),
        )
        return dict(res.data or {})

    def execute_action(
        self,
        connector: str,
        action: str,
        *,
        params: dict[str, Any] | None = None,
        connection: str = "default",
    ) -> dict[str, Any]:
        res = self._t.invoke_module(
            "external_connectors",
            "execute_action",
            _action_body(connector, action, params, connection),
        )
        return dict(res.data or {})


class AsyncConnectorsResource:
    """Asynchronous external data connector management and queries."""

    def __init__(self, transport: AsyncTransport) -> None:
        self._t = transport

    async def catalog(self) -> list[dict[str, Any]]:
        return list((await self._t.json("GET", "/v1/connectors/catalog")).get("connectors") or [])

    async def connections(self) -> list[dict[str, Any]]:
        return list((await self._t.json("GET", "/v1/connectors/connections")).get("connections") or [])

    async def connect(
        self,
        connector: str,
        *,
        scheme: str,
        values: dict[str, Any],
        connection: str = "default",
    ) -> dict[str, Any]:
        return await self._t.json(
            "POST",
            "/v1/connectors/connect",
            json_body=_connect_body(connector, scheme, values, connection),
            retry=False,
        )

    async def disconnect(self, connector: str, *, connection: str = "default") -> dict[str, Any]:
        return await self._t.json(
            "DELETE",
            f"/v1/connectors/connections/{quote(connector, safe='')}",
            params={"connection": connection},
        )

    async def notices(self, *, after: int = 0, project: str | None = None) -> dict[str, Any]:
        params: dict[str, Any] = {"after": after}
        if project:
            params["project"] = project
        return await self._t.json("GET", "/v1/connectors/notices", params=params)

    async def fetch_data(
        self,
        connector: str,
        resource: str,
        *,
        params: dict[str, Any] | None = None,
        connection: str = "default",
    ) -> dict[str, Any]:
        res = await self._t.invoke_module(
            "external_connectors",
            "fetch_data",
            _fetch_body(connector, resource, params, connection),
        )
        return dict(res.data or {})

    async def execute_action(
        self,
        connector: str,
        action: str,
        *,
        params: dict[str, Any] | None = None,
        connection: str = "default",
    ) -> dict[str, Any]:
        res = await self._t.invoke_module(
            "external_connectors",
            "execute_action",
            _action_body(connector, action, params, connection),
        )
        return dict(res.data or {})
