cmake_minimum_required(VERSION 3.24)
project(RSDWSync VERSION 3.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(NOT WIN32 OR NOT MSVC)
  message(FATAL_ERROR "RSDWSync UE4SS DLL requires Windows x64 and MSVC (matching UE4SS 4.0).")
endif()

set(UE4SS_SDK_DIR "${CMAKE_CURRENT_SOURCE_DIR}/vendor/UE4SS" CACHE PATH "Folder with UE4SS 4.0 include/ and UE4SS.lib")
if(NOT EXISTS "${UE4SS_SDK_DIR}/UE4SS.lib" OR NOT EXISTS "${UE4SS_SDK_DIR}/include/Mod/CppUserModBase.hpp")
  message(FATAL_ERROR "UE4SS SDK not found in ${UE4SS_SDK_DIR}. Pass -DUE4SS_SDK_DIR=<path-to-UE4SS-4.0-sdk>.")
endif()

add_library(RSDWSync SHARED src/RsdwSyncMod.cpp)

set_target_properties(RSDWSync PROPERTIES
  OUTPUT_NAME main
  MSVC_RUNTIME_LIBRARY MultiThreadedDLL
  RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin/RSDWSync"
  LIBRARY_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin/RSDWSync"
  ARCHIVE_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin/RSDWSync"
  PDB_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin/RSDWSync"
)

target_include_directories(RSDWSync SYSTEM PRIVATE
  "${UE4SS_SDK_DIR}/include"
  "${UE4SS_SDK_DIR}/include/Unreal"
  "${UE4SS_SDK_DIR}/include/Unreal/Core"
)

target_compile_definitions(RSDWSync PRIVATE
  FMT_HEADER_ONLY
  HAS_INPUT
  UE_BUILD_SHIPPING=1
  UE_GAME
  UNICODE
  _UNICODE
  UBT_COMPILED_PLATFORM=Win64
  OVERRIDE_PLATFORM_HEADER_NAME=Windows
  PLATFORM_WINDOWS
  PLATFORM_MICROSOFT
  RC_STRING_BUILD_STATIC
  WINVER=0x0A00
  _WIN32_WINNT=0x0A00
  NOMINMAX
  WIN32_LEAN_AND_MEAN
)

target_compile_options(RSDWSync PRIVATE /utf-8 /W4 /EHsc /Zi /bigobj /permissive-)
target_link_options(RSDWSync PRIVATE /DEBUG:FULL /OPT:REF /OPT:ICF /INCREMENTAL:NO)
target_link_libraries(RSDWSync PRIVATE "${UE4SS_SDK_DIR}/UE4SS.lib" bcrypt user32)
