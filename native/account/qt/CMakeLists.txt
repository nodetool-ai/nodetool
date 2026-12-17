# The Qt half of the account service: AccountController and related QML
# controllers, using nodetool_account's nodetool_net-backed HTTP transport.
# Built when NODETOOL_ACCOUNT_QT is on. A parent app that links it has found
# Qt already.
find_package(Qt6 6.12 REQUIRED COMPONENTS Core)
find_package(Qt6 6.12 QUIET OPTIONAL_COMPONENTS Network)

add_library(nodetool_account_qt STATIC
  src/AccountController.cpp
  include/nodetool/account/qt/AccountController.h
  src/AccountServers.cpp
  include/nodetool/account/qt/AccountServers.h
  src/CloudBrowser.cpp
  include/nodetool/account/qt/CloudBrowser.h
  src/CloudDocument.cpp
  include/nodetool/account/qt/CloudDocument.h
  src/ProjectLockState.cpp
  include/nodetool/account/qt/ProjectLockState.h
  src/ShareController.cpp
  include/nodetool/account/qt/ShareController.h
  src/TransferController.cpp
  include/nodetool/account/qt/TransferController.h
  src/QtHttpTransport.cpp
  include/nodetool/account/qt/QtHttpTransport.h
  src/TaskQueue.h)
set_target_properties(nodetool_account_qt PROPERTIES AUTOMOC ON)
target_include_directories(nodetool_account_qt PUBLIC include)
target_link_libraries(nodetool_account_qt PUBLIC nodetool_account Qt6::Core)
# The header that attaches a server token to a QNetworkRequest to that server
# only. Kept as a separate INTERFACE target for apps still migrating off Qt
# Network; nodetool_account_qt itself does not depend on Qt6::Network.
if(TARGET Qt6::Network)
  add_library(nodetool_account_server_token INTERFACE)
  target_sources(nodetool_account_server_token INTERFACE
    ${CMAKE_CURRENT_SOURCE_DIR}/include/nodetool/account/qt/ServerToken.h)
  target_include_directories(nodetool_account_server_token INTERFACE ${CMAKE_CURRENT_SOURCE_DIR}/include)
  target_link_libraries(nodetool_account_server_token INTERFACE Qt6::Core Qt6::Network)
endif()
# A QML module that registers AccountController with QML_FOREIGN reads its
# properties from these metatypes.
qt_extract_metatypes(nodetool_account_qt)

if(PROJECT_IS_TOP_LEVEL AND BUILD_TESTING)
  find_package(Qt6 6.12 QUIET OPTIONAL_COMPONENTS Test Network)
  if(Qt6Test_FOUND AND Qt6Network_FOUND AND TARGET nodetool_account_server_token)
    # The transport against a local HTTP server, and two controllers standing
    # in for the two apps against the fake token server: TC1's second app,
    # sign-out reaching the other app, and TC91's policy half.
    add_executable(account_qt_tests tests/tst_account_qt.cpp tests/header_alone.cpp)
    set_target_properties(account_qt_tests PROPERTIES AUTOMOC ON)
    target_link_libraries(account_qt_tests PRIVATE nodetool_account_qt nodetool_account_server_token
                                                   nlohmann_json::nlohmann_json Qt6::Test Qt6::Network)
    target_include_directories(account_qt_tests PRIVATE ../tests)
    add_test(NAME account_qt_tests COMMAND account_qt_tests)
    set(account_qt_test_env "QT_QPA_PLATFORM=offscreen")
    if(NODETOOL_ACCOUNT_TSAN)
      # Qt and the libraries it loads are uninstrumented. The file suppresses
      # reports inside them only (tests/tsan.supp).
      list(APPEND account_qt_test_env
        "TSAN_OPTIONS=suppressions=${CMAKE_CURRENT_SOURCE_DIR}/tests/tsan.supp halt_on_error=1")
    endif()
    set_tests_properties(account_qt_tests PROPERTIES ENVIRONMENT "${account_qt_test_env}")
  else()
    message(STATUS "nodetool_account_qt: skipping account_qt_tests (requires Qt6::Test and Qt6::Network)")
  endif()
endif()
