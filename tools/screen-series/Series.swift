func series(count: Int, capture: (Int) throws -> Bool, advance: () throws -> Void) rethrows -> Int {
    for number in 1...count {
        guard try capture(number) else { return number - 1 }
        if number < count { try advance() }
    }
    return count
}
