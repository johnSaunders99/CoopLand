// Version-only child for the isolated desktop fixture. No provider or PATH discovery.
if (process.argv[3] !== '--version') process.exitCode = 1;
else
    console.log(
        process.argv[2] === 'dsh'
            ? '0.2.2-rc.5'
            : process.argv[2] === 'agy'
              ? process.env.COOPLAND_SCENARIO === 'catalog-old'
                  ? '1.5.0'
                  : '1.5.25'
              : '4.0.0',
    );
