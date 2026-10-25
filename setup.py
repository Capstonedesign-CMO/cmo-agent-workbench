"""Include repository-owned runtime definitions in installed distributions."""
from pathlib import Path
from shutil import copyfile

from setuptools import setup
from setuptools.command.build_py import build_py


class BuildPy(build_py):
    assets = (
        ('config/marketing.v1.json', 'marketing.v1.json'),
        ('deploy/cloudflare/migrations/0002_execution_feedback.sql', '0002_execution_feedback.sql'),
    )

    def run(self):
        super().run()
        root = Path(__file__).resolve().parent
        destination = Path(self.build_lib) / 'cmo_context' / 'data'
        destination.mkdir(parents=True, exist_ok=True)
        for source, name in self.assets:
            copyfile(root / source, destination / name)


setup(cmdclass={'build_py': BuildPy})
