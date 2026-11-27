import XCTest

/// Smoke UI test: launch the app against a LOCAL API, wait for the main screen, attach screenshots.
/// Adopt: set the bundle's UI-test target, the identifier of your main screen, and the env keys your app reads.
final class SmokeUITests: XCTestCase {
    private let mainScreenIdentifier = "main.screen" // set this accessibilityIdentifier on your root view

    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    private func localAPIBaseURL() throws -> String {
        let url = ProcessInfo.processInfo.environment["API_BASE_URL"] ?? "http://localhost:4000"
        // Fail closed: refuse non-local hosts.
        let host = URL(string: url)?.host ?? ""
        guard ["localhost", "127.0.0.1", "::1"].contains(host) else {
            throw XCTSkip("API_BASE_URL host \"\(host)\" is not local - refusing to run")
        }
        return url
    }

    func testLaunchShowsMainScreen() throws {
        let app = XCUIApplication()
        app.launchEnvironment["API_BASE_URL"] = try localAPIBaseURL()
        app.launchArguments += ["-UITests", "1"]
        app.launch()

        let main = app.otherElements[mainScreenIdentifier]
        XCTAssertTrue(main.waitForExistence(timeout: 15), "main screen \(mainScreenIdentifier) did not appear")

        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "main-\(UIDevice.current.userInterfaceIdiom == .pad ? "pad" : "phone")"
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testRotationKeepsMainScreen() throws {
        let app = XCUIApplication()
        app.launchEnvironment["API_BASE_URL"] = try localAPIBaseURL()
        app.launch()
        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(app.otherElements[mainScreenIdentifier].waitForExistence(timeout: 10))
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "main-landscape"
        shot.lifetime = .keepAlways
        add(shot)
        XCUIDevice.shared.orientation = .portrait
    }
}
