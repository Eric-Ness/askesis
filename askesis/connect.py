"""Connect this PC to Askesis on Cloudflare: python -m askesis.connect"""
from getpass import getpass

from . import cloud


def main():
    print("Connect Askesis on this PC to the Cloudflare version.")
    print("You need the service token from Zero Trust > Access > Service auth.\n")
    url = input("Address [https://askesisapp.com]: ").strip() or "https://askesisapp.com"
    client_id = input("Client ID: ").strip()
    client_secret = getpass("Client secret (hidden): ").strip()
    if not client_id or not client_secret:
        print("Both the client ID and secret are needed. Nothing was saved.")
        return

    config = {"url": url.rstrip("/"), "client_id": client_id, "client_secret": client_secret}
    try:
        cloud.fetch_notifications(config)
    except Exception as error:
        print(f"\nCouldn't connect: {error}\nNothing was saved.")
        return
    cloud.save_config(url, client_id, client_secret)
    print("\nConnected. Restart Askesis from the tray icon to switch over.")


if __name__ == "__main__":
    main()
