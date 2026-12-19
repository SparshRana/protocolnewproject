"""Private Vercel Blob persistence for one SQLite database per browser."""

import logging
import re
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


MAX_DATABASE_BYTES = 24 * 1024 * 1024
LOGGER = logging.getLogger(__name__)
TOKEN_FORMAT = re.compile(r"vercel_blob_rw_([A-Za-z0-9]+)_.+")


class DrillStorageError(Exception):
    def __init__(self, message, status=503):
        super().__init__(message)
        self.status = status


class PrivateDrillStore:
    def __init__(self, token):
        match = TOKEN_FORMAT.fullmatch(token)
        if not match:
            raise DrillStorageError("The exercise storage is not configured.")
        self.origin = f"https://{match[1]}.private.blob.vercel-storage.com"
        self.authorization = f"Bearer {token}"

    @staticmethod
    def pathname(browser_id):
        return f"drills/{browser_id}.sqlite3"

    def load(self, browser_id):
        request = Request(
            f"{self.origin}/{self.pathname(browser_id)}?cache=0",
            headers={"Authorization": self.authorization, "Cache-Control": "no-cache"},
        )
        try:
            with urlopen(request, timeout=8) as response:
                contents = response.read(MAX_DATABASE_BYTES + 1)
                etag = response.headers.get("ETag")
        except HTTPError as error:
            if error.code == 404:
                return None, None
            LOGGER.warning("Drill storage read returned %s", error.code)
            raise DrillStorageError("Could not load the drill. Try again.") from None
        except (URLError, TimeoutError):
            raise DrillStorageError("Could not load the drill. Try again.") from None
        if not etag or len(contents) > MAX_DATABASE_BYTES:
            raise DrillStorageError("Could not read the saved drill. Start a fresh drill from the homepage.")
        return contents, etag

    def save(self, browser_id, contents, etag):
        if len(contents) > MAX_DATABASE_BYTES:
            raise DrillStorageError("This drill has reached its photo storage limit.", 413)
        headers = {
            "Authorization": self.authorization,
            "Content-Type": "application/octet-stream",
            "x-api-version": "12",
            "x-vercel-blob-access": "private",
            "x-add-random-suffix": "0",
            "x-allow-overwrite": "1" if etag else "0",
        }
        if etag:
            headers["x-if-match"] = etag
        query = urlencode({"pathname": self.pathname(browser_id)})
        request = Request(f"https://blob.vercel-storage.com/?{query}", contents, headers, method="PUT")
        try:
            with urlopen(request, timeout=10):
                pass
        except HTTPError as error:
            if error.code in (409, 412):
                raise DrillStorageError("The drill changed. Review the refreshed plan before continuing.", 409) from None
            LOGGER.warning("Drill storage write returned %s", error.code)
            raise DrillStorageError("Could not save this action. Try again.") from None
        except (URLError, TimeoutError):
            raise DrillStorageError("Could not save this action. Try again.") from None
