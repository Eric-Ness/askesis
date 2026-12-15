import os
import tempfile
import unittest
import urllib.error
import uuid
import winreg
from pathlib import Path
from unittest import mock

from askesis import cloud, connect_window, packaged, startup


class StartupTests(unittest.TestCase):
    """Uses a throwaway key under HKCU\\Software, never the real Run key."""

    def setUp(self):
        self.parent = rf"Software\AskesisTest-{uuid.uuid4().hex}"
        self.key = self.parent + r"\Run"
        self.exe = r"C:\Users\someone\Downloads\Askesis.exe"

    def tearDown(self):
        for path in (self.key, self.parent):
            try:
                winreg.DeleteKey(winreg.HKEY_CURRENT_USER, path)
            except FileNotFoundError:
                pass

    def test_off_until_enabled(self):
        self.assertIsNone(startup.current(self.key))
        self.assertFalse(startup.is_enabled(self.exe, self.key))

    def test_enable_quotes_the_path(self):
        startup.enable(self.exe, self.key)
        self.assertEqual(startup.current(self.key), f'"{self.exe}"')
        self.assertTrue(startup.is_enabled(self.exe, self.key))
        self.assertTrue(startup.is_enabled(self.exe.upper(), self.key))

    def test_disable(self):
        startup.enable(self.exe, self.key)
        startup.disable(self.key)
        self.assertIsNone(startup.current(self.key))
        startup.disable(self.key)  # already off: no error

    def test_follow_moves_to_the_new_exe(self):
        startup.enable(r"C:\old\Askesis.exe", self.key)
        startup.follow(self.exe, self.key)
        self.assertTrue(startup.is_enabled(self.exe, self.key))

    def test_follow_leaves_it_off(self):
        startup.follow(self.exe, self.key)
        self.assertIsNone(startup.current(self.key))

    def test_default_key_is_the_users_run_key(self):
        self.assertEqual(startup.RUN_KEY, r"Software\Microsoft\Windows\CurrentVersion\Run")


class TryConnectTests(unittest.TestCase):
    def setUp(self):
        self.saved = []

    def save(self, url, key):
        self.saved.append((url, key))

    def connect(self, key, fetch):
        return connect_window.try_connect("https://example.test/", key, fetch=fetch, save=self.save)

    def test_saves_a_working_key(self):
        seen = []
        config, error = self.connect("  abc123 \n", lambda c: seen.append(c) or {"events": [], "settings": {}})
        self.assertIsNone(error)
        self.assertEqual(config, {"url": "https://example.test", "key": "abc123"})
        self.assertEqual(seen, [config])
        self.assertEqual(self.saved, [("https://example.test", "abc123")])

    def test_empty_key(self):
        fetch = mock.Mock()
        config, error = self.connect("   ", fetch)
        self.assertIsNone(config)
        self.assertIn("Paste", error)
        fetch.assert_not_called()
        self.assertEqual(self.saved, [])

    def test_rejected_key_saves_nothing(self):
        def fetch(config):
            raise PermissionError("Askesis didn't recognise this device key.")
        config, error = self.connect("bad", fetch)
        self.assertIsNone(config)
        self.assertIn("didn't recognise", error)
        self.assertEqual(self.saved, [])

    def test_offline(self):
        def fetch(config):
            raise urllib.error.URLError("no route")
        config, error = self.connect("abc", fetch)
        self.assertIsNone(config)
        self.assertIn("Couldn't reach", error)
        self.assertEqual(self.saved, [])

    def test_server_error(self):
        def fetch(config):
            raise urllib.error.HTTPError("https://example.test", 500, "oops", {}, None)
        config, error = self.connect("abc", fetch)
        self.assertIsNone(config)
        self.assertIn("500", error)
        self.assertEqual(self.saved, [])


class MutexTests(unittest.TestCase):
    def test_usual_folder_shares_the_source_versions_name(self):
        usual = Path(r"C:\Users\someone\AppData\Roaming\Askesis")
        self.assertEqual(packaged.mutex_name(Path(str(usual).upper()), usual), "Local\\Askesis")

    def test_other_folders_get_their_own(self):
        usual = Path(r"C:\Users\someone\AppData\Roaming\Askesis")
        one = packaged.mutex_name(Path(r"D:\scratch\a\Askesis"), usual)
        two = packaged.mutex_name(Path(r"D:\scratch\b\Askesis"), usual)
        self.assertNotEqual(one, "Local\\Askesis")
        self.assertNotEqual(one, two)
        self.assertEqual(one, packaged.mutex_name(Path(r"d:\SCRATCH\a\Askesis"), usual))

    def test_profile_folder_ignores_the_variable(self):
        with mock.patch.dict(os.environ, {"APPDATA": r"D:\nowhere"}):
            folder = packaged.profile_data_dir()
        self.assertIsNotNone(folder)
        self.assertNotIn("nowhere", str(folder))
        self.assertEqual(folder.name, "Askesis")


class ForgetTests(unittest.TestCase):
    def test_forget_removes_key_and_address(self):
        with tempfile.TemporaryDirectory() as folder:
            config = Path(folder) / "cloud.json"
            config.write_text('{"url": "https://example.test"}', encoding="utf-8")
            with mock.patch.object(cloud, "CONFIG", config), \
                    mock.patch.object(cloud.keyring, "delete_password") as delete:
                cloud.forget()
                cloud.forget()  # nothing left: still fine
            self.assertFalse(config.exists())
            delete.assert_called_with(cloud.SERVICE, cloud.KEY_NAME)

    def test_service_name_default(self):
        if not os.environ.get("ASKESIS_KEYRING_SERVICE"):
            self.assertEqual(cloud.SERVICE, "Askesis")


if __name__ == "__main__":
    unittest.main()
