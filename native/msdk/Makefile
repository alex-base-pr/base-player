# bp-msdk-probe, built inside ubuntu:18.04 (glibc 2.27, the head unit's) by build.sh.
# libstdc++/libgcc static; linked against stubs of the unit's libmfxhw64 / libva /
# libva-drm made from their export lists (abi/), every import checked.
OUT ?= out
CXX = g++
CXXFLAGS = -std=c++14 -O2 -g0 -Wall -Wno-missing-field-initializers -DNDEBUG -Isrc -Iabi/include
SRCS = src/probe.cpp src/decoder_msdk.cpp src/nal_reader.cpp src/mgvf.cpp
STUBS = $(OUT)/stub/libmfxhw64.so $(OUT)/stub/libva.so.1 $(OUT)/stub/libva-drm.so.1
LIBS = -lpthread -ldl -lm -static-libstdc++ -static-libgcc -Wl,--dynamic-linker=/lib/ld-linux-x86-64.so.2

all: $(OUT)/bp-msdk-probe

$(OUT)/stub/libmfxhw64.so: abi/libmfx.symbols
	@mkdir -p $(@D)
	python3 tools/ramses_abi.py stub-source $< > $(@D)/mfx_stub.c
	gcc -shared -Wl,-soname,libmfxhw64.so -o $@ $(@D)/mfx_stub.c
$(OUT)/stub/libva.so.1: abi/libva.symbols
	@mkdir -p $(@D)
	python3 tools/ramses_abi.py stub-source $< > $(@D)/va_stub.c
	gcc -shared -Wl,-soname,libva.so.1 -o $@ $(@D)/va_stub.c
$(OUT)/stub/libva-drm.so.1: abi/libva-drm.symbols
	@mkdir -p $(@D)
	python3 tools/ramses_abi.py stub-source $< > $(@D)/va_drm_stub.c
	gcc -shared -Wl,-soname,libva-drm.so.1 -o $@ $(@D)/va_drm_stub.c

$(OUT)/bp-msdk-probe: $(SRCS) $(wildcard src/*.h) $(STUBS)
	$(CXX) $(CXXFLAGS) -o $@ $(SRCS) $(STUBS) $(LIBS)
	python3 tools/woc_abi.py check-imports $@ --prefix MFX va -- abi/libmfx.symbols abi/libva.symbols abi/libva-drm.symbols
	strip $@
