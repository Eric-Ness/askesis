"""The small window the packaged app shows to connect this PC to an account."""
import threading
import urllib.error
import webbrowser

from . import cloud

DEFAULT_URL = "https://askesisapp.org"


def try_connect(url, key, fetch=None, save=None):
    """Check the key against Askesis and save it if it works.

    Returns (config, None) on success or (None, message) if it didn't work. Nothing is saved on failure.
    """
    fetch = fetch or cloud.fetch_notifications
    save = save or cloud.save_config
    key = key.strip()
    if not key:
        return None, "Paste the key from the Askesis page first."
    config = {"url": url.rstrip("/"), "key": key}
    try:
        fetch(config)
    except PermissionError as error:
        return None, str(error) + " Make a new key and paste that."
    except urllib.error.HTTPError as error:
        return None, f"Askesis answered with an error ({error.code}). Try again in a minute."
    except (urllib.error.URLError, OSError) as error:
        reason = getattr(error, "reason", error)
        return None, f"Couldn't reach Askesis. Check this PC is online. ({reason})"
    except ValueError:
        return None, "Askesis sent back something unexpected. Try again in a minute."
    save(config["url"], key)
    return config, None


def ask(message=None, url=DEFAULT_URL, icon=None):
    """Show the window until the person connects or closes it. Returns the saved config, or None."""
    import tkinter as tk
    from tkinter import ttk

    result = {}
    root = tk.Tk()
    root.title("Connect Askesis")
    root.resizable(False, False)
    if icon:
        try:
            root.iconphoto(True, tk.PhotoImage(file=str(icon)))
        except tk.TclError:
            pass

    frame = ttk.Frame(root, padding=20)
    frame.grid(sticky="nsew")
    wrap = 400

    ttk.Label(frame, text="Connect this PC to Askesis", font=("Segoe UI", 13, "bold")).grid(sticky="w")
    if message:
        ttk.Label(frame, text=message, wraplength=wrap, foreground="#a33").grid(sticky="w", pady=(8, 0))
    steps = (
        "1. Open askesisapp.org and sign in.\n"
        "2. Open Notifications.\n"
        "3. Click “Connect a Windows PC” and copy the key it shows.\n"
        "4. Paste the key below and click Connect."
    )
    ttk.Label(frame, text=steps, wraplength=wrap, justify="left").grid(sticky="w", pady=(10, 6))
    ttk.Button(frame, text="Open askesisapp.org", command=lambda: webbrowser.open(url)).grid(sticky="w")

    ttk.Label(frame, text="Device key").grid(sticky="w", pady=(14, 2))
    key_var = tk.StringVar()
    entry = ttk.Entry(frame, textvariable=key_var, show="•", width=52)
    entry.grid(sticky="we")
    status = ttk.Label(frame, text="", wraplength=wrap, foreground="#a33")
    status.grid(sticky="w", pady=(6, 0))
    button = ttk.Button(frame, text="Connect")
    button.grid(sticky="e", pady=(10, 0))

    def finished(config, error):
        if config:
            result["config"] = config
            root.destroy()
            return
        status.configure(text=error, foreground="#a33")
        button.state(["!disabled"])
        entry.state(["!disabled"])

    def connect(_event=None):
        if button.instate(["disabled"]):
            return
        button.state(["disabled"])
        entry.state(["disabled"])
        status.configure(text="Checking the key…", foreground="")
        key = key_var.get()

        # Tk may only be touched from this thread, so the check runs elsewhere and this one looks for its answer.
        answer = []
        threading.Thread(target=lambda: answer.append(try_connect(url, key)), daemon=True).start()

        def poll():
            if answer:
                finished(*answer[0])
            else:
                root.after(100, poll)

        root.after(100, poll)

    button.configure(command=connect)
    root.bind("<Return>", connect)
    entry.focus_set()
    root.eval("tk::PlaceWindow . center")
    root.lift()
    root.attributes("-topmost", True)
    root.after(500, lambda: root.attributes("-topmost", False))
    root.mainloop()
    return result.get("config")
