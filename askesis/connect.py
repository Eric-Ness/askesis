"""Connect this PC to an Askesis account: python -m askesis.connect"""
from getpass import getpass

from . import cloud


def main():
    print("Connect the Askesis Windows app on this PC to your account.")
    print("Make a key on the Askesis page: open Notifications, then Connect a Windows PC.\n")
    url = input("Address [https://askesisapp.org]: ").strip() or "https://askesisapp.org"
    key = getpass("Device key (hidden as you paste): ").strip()
    if not key:
        print("No key entered. Nothing was saved.")
        return

    config = {"url": url.rstrip("/"), "key": key}
    try:
        result = cloud.fetch_notifications(config)
    except Exception as error:
        print(f"\nCouldn't connect: {error}\nNothing was saved.")
        return
    cloud.save_config(url, key)
    print(f"\nConnected as {result.get('email', 'you')}. Quit Askesis from the tray icon and start it again to switch over.")


if __name__ == "__main__":
    main()
