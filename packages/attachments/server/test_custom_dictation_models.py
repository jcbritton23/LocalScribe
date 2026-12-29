"""Settings > Dictation > Use a different dictation model. Uses made-up header-only files, no audio."""
import json
import struct

import pytest
from fastapi import HTTPException

import main

HEADER = [0x67676D6C, 51864, 1500, 384, 6, 4, 448, 384, 6, 4, 80, 1]


def model_file(folder, name="ggml-mine.en.bin", size=30 * 1024 * 1024, **changes):
    values = list(HEADER)
    for index, value in changes.items():
        values[int(index[1:])] = value
    path = folder / name
    with open(path, "wb") as handle:
        handle.write(struct.pack("<I11i", *values))
        handle.truncate(size)  # sparse; takes no real space
    return str(path)


@pytest.fixture
def models_dir(tmp_path, monkeypatch):
    managed = tmp_path / "managed"
    managed.mkdir()
    monkeypatch.setenv("LOCALSCRIBE_MODELS_DIR", str(managed))
    monkeypatch.setattr(main, "STT_CUSTOM_MODELS", {"live": None, "session": None})
    monkeypatch.setattr(main, "_STT_CUSTOM_MODELS_LOADED", False)
    for key in ("whispercpp", "whispercpp_live"):
        monkeypatch.setitem(main.STT_MODELS[key], "model_file", None)
        monkeypatch.setitem(main.WARMED_MODELS, key, None)
    for name in (main.STT_LIVE_MODEL_FILENAME, main.STT_SESSION_MODEL_FILENAME):
        model_file(managed, name)
    return managed


def test_reads_size_and_language_from_the_header(tmp_path):
    info = main._inspect_whisper_model_file(model_file(tmp_path))
    assert (info["name"], info["size_mb"], info["english_only"]) == ("ggml-mine.en.bin", 30, True)
    assert main._inspect_whisper_model_file(model_file(tmp_path, "large.bin", _1=51866, _10=128))["english_only"] is False


@pytest.mark.parametrize("changes", [{"_0": 0x46554747}, {"_1": 32000}, {"_2": 77}, {"_10": 40}, {"_3": -1}])
def test_refuses_files_that_are_not_whisper_models(tmp_path, changes):
    with pytest.raises(HTTPException) as error:
        main._inspect_whisper_model_file(model_file(tmp_path, **changes))
    assert error.value.status_code == 422 and error.value.detail == main.STT_CUSTOM_ERR_FORMAT


def test_refuses_missing_relative_tiny_and_cut_short_files(tmp_path):
    tiny = tmp_path / "x.bin"
    tiny.write_bytes(b"hello")
    for path, code in ((str(tmp_path / "none.bin"), 404), ("ggml.bin", 404), ("", 404), (str(tiny), 422)):
        with pytest.raises(HTTPException) as error:
            main._inspect_whisper_model_file(path)
        assert error.value.status_code == code
    with pytest.raises(HTTPException) as error:
        main._inspect_whisper_model_file(model_file(tmp_path, size=1024 * 1024))
    assert error.value.detail == main.STT_CUSTOM_ERR_INCOMPLETE


def test_choice_applies_to_one_role_drops_the_loaded_model_and_survives_a_restart(models_dir, tmp_path):
    mine = model_file(tmp_path)
    main.check_whispercpp_availability()
    session_before = main._get_whispercpp_session_model_file()
    main.WARMED_MODELS["whispercpp_live"] = object()
    main.WARMED_MODELS["whispercpp"] = kept = object()
    main._set_custom_stt_model("live", mine)
    assert main._get_whispercpp_live_model_file() == mine
    assert main._get_whispercpp_session_model_file() == session_before
    assert main.WARMED_MODELS["whispercpp_live"] is None and main.WARMED_MODELS["whispercpp"] is kept
    assert main.STT_MODELS["whispercpp_live"]["model_id"] == "ggml-mine.en"
    # A fresh start reads the saved choice.
    main.STT_CUSTOM_MODELS.update(live=None, session=None)
    main._STT_CUSTOM_MODELS_LOADED = False
    assert main._get_whispercpp_live_model_file() == mine


@pytest.mark.parametrize("role,getter", [("live", "_get_whispercpp_live_model_file"), ("session", "_get_whispercpp_session_model_file")])
def test_recommended_model_returns_when_cleared_or_when_the_file_disappears(models_dir, tmp_path, role, getter):
    recommended = getattr(main, getter)()
    mine = model_file(tmp_path)
    main._set_custom_stt_model(role, mine)
    assert getattr(main, getter)() == mine
    (tmp_path / "ggml-mine.en.bin").unlink()
    assert getattr(main, getter)() == recommended
    assert main._custom_stt_models_status()[role]["missing"] is True
    main._set_custom_stt_model(role, None)
    assert getattr(main, getter)() == recommended
    assert main._custom_stt_models_status()[role] is None


def test_damaged_saved_choice_falls_back_to_the_recommended_models(models_dir):
    (models_dir / main.STT_CUSTOM_MODELS_FILENAME).write_text("{not json", encoding="utf-8")
    assert main._get_whispercpp_live_model_file() == str(models_dir / main.STT_LIVE_MODEL_FILENAME)
    (models_dir / main.STT_CUSTOM_MODELS_FILENAME).write_text(json.dumps({"live": 5, "session": "relative.bin"}), encoding="utf-8")
    main._STT_CUSTOM_MODELS_LOADED = False
    assert main._get_whispercpp_session_model_file() == str(models_dir / main.STT_SESSION_MODEL_FILENAME)
